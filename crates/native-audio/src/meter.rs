use rodio::{Source,Sample,SampleRate,ChannelCount,source::SeekError};
use std::{sync::{Arc,Mutex,atomic::{AtomicU32,Ordering}},time::Duration};

#[derive(Clone,Default)]
pub struct MeterHub(Arc<Mutex<Option<(u64,Arc<AtomicU32>)>>>);
impl MeterHub {
    pub fn begin(&self,attempt:u64)->Arc<AtomicU32>{
        let value=Arc::new(AtomicU32::new(0));
        if let Ok(mut slot)=self.0.lock(){*slot=Some((attempt,value.clone()));}
        value
    }
    pub fn clear(&self){if let Ok(mut slot)=self.0.lock(){*slot=None;}}
    pub fn read(&self,attempt:u64)->f32{
        self.0.lock().ok().and_then(|slot|slot.as_ref().filter(|(id,_)|*id==attempt)
            .map(|(_,value)|f32::from_bits(value.load(Ordering::Relaxed)))).unwrap_or(0.)
    }
}

const MAX_CHANNELS:usize=32;
#[derive(Clone,Copy,Default)]
struct Band{low:f32,dc:f32}
pub struct Metered<S>{
    inner:S,value:Arc<AtomicU32>,bands:[Band;MAX_CHANNELS],rate:u32,channels:usize,channel:usize,
    low_alpha:f32,dc_alpha:f32,sum:f32,count:u32,window:u32,
}
impl<S:Source> Metered<S>{
    pub fn new(inner:S,value:Arc<AtomicU32>)->Self{
        Self{inner,value,bands:[Band::default();MAX_CHANNELS],rate:0,channels:0,channel:0,
            low_alpha:0.,dc_alpha:0.,sum:0.,count:0,window:1}
    }
    fn reset(&mut self){
        self.bands=[Band::default();MAX_CHANNELS];self.channel=0;self.sum=0.;self.count=0;
        self.value.store(0,Ordering::Relaxed);
    }
    fn refresh(&mut self){
        let rate=self.inner.sample_rate().get();
        let channels=self.inner.channels().get() as usize;
        if rate==self.rate&&channels==self.channels{return;}
        self.reset();self.rate=rate;self.channels=channels;
        self.low_alpha=1.-(-2.*std::f32::consts::PI*140./rate as f32).exp();
        self.dc_alpha=1.-(-2.*std::f32::consts::PI*25./rate as f32).exp();
        self.window=(rate/50).max(1).saturating_mul(channels as u32);
    }
}
impl<S:Source> Iterator for Metered<S>{
    type Item=Sample;
    fn next(&mut self)->Option<Sample>{
        if self.channel==0{self.refresh();}
        let Some(raw)=self.inner.next() else{self.value.store(0,Ordering::Relaxed);return None;};
        if self.channels>MAX_CHANNELS{return Some(raw);}
        let b=&mut self.bands[self.channel];
        let x=if raw.is_finite(){raw.clamp(-1.,1.)}else{0.};
        b.low+=self.low_alpha*(x-b.low);
        b.dc+=self.dc_alpha*(b.low-b.dc);
        let bass=b.low-b.dc;
        self.sum+=bass*bass;self.count+=1;
        self.channel=(self.channel+1)%self.channels.max(1);
        if self.count>=self.window{
            let level=(self.sum/self.count as f32).sqrt().clamp(0.,1.);
            self.value.store(level.to_bits(),Ordering::Relaxed);self.sum=0.;self.count=0;
        }
        Some(raw)
    }
    fn size_hint(&self)->(usize,Option<usize>){self.inner.size_hint()}
}
impl<S:Source> Source for Metered<S>{
    fn current_span_len(&self)->Option<usize>{self.inner.current_span_len()}
    fn channels(&self)->ChannelCount{self.inner.channels()}
    fn sample_rate(&self)->SampleRate{self.inner.sample_rate()}
    fn total_duration(&self)->Option<Duration>{self.inner.total_duration()}
    fn try_seek(&mut self,pos:Duration)->Result<(),SeekError>{self.inner.try_seek(pos)?;self.reset();Ok(())}
}
#[cfg(test)]
mod tests{
    use super::*;
    use rodio::buffer::SamplesBuffer;
    fn level(freq:f32)->f32{
        let hub=MeterHub::default();let v=hub.begin(1);
        let data:Vec<Sample>=(0..48000).map(|i|(2.*std::f32::consts::PI*freq*i as f32/48000.).sin()*0.8).collect();
        let source=SamplesBuffer::new(ChannelCount::new(1).unwrap(),SampleRate::new(48000).unwrap(),data.clone());
        let measured:Vec<_>=Metered::new(source,v).take(data.len()).collect();
        assert_eq!(measured,data);hub.read(1)
    }
    #[test]fn bass_dominates_high_frequency(){assert!(level(70.)>level(4000.)*8.);}
    #[test]fn old_attempt_cannot_change_new_meter(){
        let hub=MeterHub::default();let old=hub.begin(1);let new=hub.begin(2);
        old.store(0.9f32.to_bits(),Ordering::Relaxed);new.store(0.2f32.to_bits(),Ordering::Relaxed);
        assert_eq!(hub.read(1),0.);assert_eq!(hub.read(2),0.2);
        hub.clear();assert_eq!(hub.read(2),0.);
    }
}
