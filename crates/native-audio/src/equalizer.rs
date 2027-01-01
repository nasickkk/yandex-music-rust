use rodio::{Source, Sample, SampleRate, ChannelCount, source::SeekError};
use std::{sync::{Arc,atomic::{AtomicU64,Ordering}},time::Duration};

pub const FREQUENCIES:[f64;5]=[60.,250.,1000.,4000.,12000.];
const MAX_CHANNELS:usize=32;
#[derive(Clone,Copy,Debug,Default,PartialEq,Eq)]
pub struct EqConfig { pub enabled:bool,pub gains:[i8;5] }
impl EqConfig {
    pub fn validate(self)->Result<Self,String>{
        if self.gains.iter().any(|g|!(-12..=12).contains(g)){return Err("EQ gain must be between -12 and 12 dB".into());}
        Ok(self)
    }
    fn pack(self)->u64{
        self.gains.iter().enumerate().fold(self.enabled as u64,|bits,(i,g)|bits|(((*g as i16+12) as u64)<<(1+i*5)))
    }
    fn unpack(bits:u64)->Self{
        Self{enabled:bits&1!=0,gains:std::array::from_fn(|i|((bits>>(1+i*5))&31) as i8-12)}
    }
}
#[derive(Clone)]
pub struct EqControl(Arc<AtomicU64>);
impl Default for EqControl{fn default()->Self{Self(Arc::new(AtomicU64::new(EqConfig::default().pack())))}}
impl EqControl{
    pub fn set(&self,config:EqConfig)->Result<(),String>{self.0.store(config.validate()?.pack(),Ordering::Relaxed);Ok(())}
}
#[derive(Clone,Copy)]
struct Coeff { b0:f64,b1:f64,b2:f64,a1:f64,a2:f64 }
impl Default for Coeff{fn default()->Self{Self{b0:1.,b1:0.,b2:0.,a1:0.,a2:0.}}}
impl Coeff{
    fn magnitude_squared(self,w:f64)->f64{
        let (sin,cos)=w.sin_cos();
        let cos2=2.*cos*cos-1.;let sin2=2.*sin*cos;
        let num=(self.b0+self.b1*cos+self.b2*cos2).powi(2)+(self.b1*sin+self.b2*sin2).powi(2);
        let den=(1.+self.a1*cos+self.a2*cos2).powi(2)+(self.a1*sin+self.a2*sin2).powi(2);
        num/den.max(1e-30)
    }
    fn peak(rate:u32,freq:f64,gain:i8)->Self{
        if gain==0 || freq>=rate as f64*0.49{return Self::default();}
        let a=10f64.powf(gain as f64/40.);
        let w=2.*std::f64::consts::PI*freq/rate as f64;
        let alpha=w.sin()/(2.*0.9);
        let a0=1.+alpha/a;
        Self{b0:(1.+alpha*a)/a0,b1:-2.*w.cos()/a0,b2:(1.-alpha*a)/a0,a1:-2.*w.cos()/a0,a2:(1.-alpha/a)/a0}
    }
}
#[derive(Clone,Copy,Default)]
struct Delay{z1:f64,z2:f64}
impl Delay{
    fn run(&mut self,c:Coeff,x:f64)->f64{
        let y=c.b0*x+self.z1;
        self.z1=c.b1*x-c.a1*y+self.z2;
        self.z2=c.b2*x-c.a2*y;
        if self.z1.abs()<1e-25{self.z1=0.;}
        if self.z2.abs()<1e-25{self.z2=0.;}
        y
    }
}
pub struct Equalizer<S>{
    inner:S,control:EqControl,bits:u64,rate:u32,channels:usize,channel:usize,
    coeff:[Coeff;5],delay:[[Delay;5];MAX_CHANNELS],enabled:bool,preamp:f64,
}
impl<S:Source> Equalizer<S>{
    pub fn new(inner:S,control:EqControl)->Self{
        Self{inner,control,bits:u64::MAX,rate:0,channels:0,channel:0,coeff:[Coeff::default();5],
            delay:[[Delay::default();5];MAX_CHANNELS],enabled:false,preamp:1.}
    }
    fn refresh(&mut self){
        let rate=self.inner.sample_rate().get();
        let channels=self.inner.channels().get() as usize;
        let bits=self.control.0.load(Ordering::Relaxed);
        if self.bits==bits && self.rate==rate && self.channels==channels{return;}
        self.bits=bits;self.rate=rate;self.channels=channels;self.channel=0;
        self.delay=[[Delay::default();5];MAX_CHANNELS];
        let config=EqConfig::unpack(bits);
        self.enabled=config.enabled && config.gains.iter().any(|&g|g!=0) && channels<=MAX_CHANNELS;
        self.coeff=std::array::from_fn(|i|Coeff::peak(rate,FREQUENCIES[i],config.gains[i]));
        // Estimate the cascade peak on a logarithmic grid, with 1 dB margin.
        // Unlike summing boosts of distant bands, this preserves usable volume.
        let mut peak=1f64;
        if self.enabled && rate>20 {
            let upper=rate as f64/2.;
            for i in 0..=192 {
                let freq=10.*(upper/10.).powf(i as f64/192.);
                let w=2.*std::f64::consts::PI*freq/rate as f64;
                let response=self.coeff.iter().map(|c|c.magnitude_squared(w)).product::<f64>();
                if response.is_finite(){peak=peak.max(response);}
            }
        }
        self.preamp=10f64.powf(-1./20.)/peak.sqrt();
    }
}
impl<S:Source> Iterator for Equalizer<S>{
    type Item=Sample;
    fn next(&mut self)->Option<Sample>{
        if self.channel==0{self.refresh();}
        let raw=self.inner.next()?;
        let channel=self.channel;
        self.channel=(channel+1)%self.channels.max(1);
        if !self.enabled{return Some(raw);}
        let mut x=raw as f64*self.preamp;
        for i in 0..5{x=self.delay[channel][i].run(self.coeff[i],x);}
        Some(if x.is_finite(){x.clamp(-1.,1.) as Sample}else{0.})
    }
    fn size_hint(&self)->(usize,Option<usize>){self.inner.size_hint()}
}
impl<S:Source> Source for Equalizer<S>{
    fn current_span_len(&self)->Option<usize>{self.inner.current_span_len()}
    fn channels(&self)->ChannelCount{self.inner.channels()}
    fn sample_rate(&self)->SampleRate{self.inner.sample_rate()}
    fn total_duration(&self)->Option<Duration>{self.inner.total_duration()}
    fn try_seek(&mut self,pos:Duration)->Result<(),SeekError>{
        self.inner.try_seek(pos)?;self.channel=0;self.delay=[[Delay::default();5];MAX_CHANNELS];Ok(())
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    use rodio::buffer::SamplesBuffer;
    fn buffer(data:Vec<Sample>)->SamplesBuffer{SamplesBuffer::new(ChannelCount::new(2).unwrap(),SampleRate::new(48000).unwrap(),data)}
    #[test]fn config_roundtrip_and_validation(){
        let c=EqConfig{enabled:true,gains:[-12,-1,0,1,12]};
        assert_eq!(EqConfig::unpack(c.pack()),c);
        assert!(EqConfig{enabled:true,gains:[13;5]}.validate().is_err());
    }
    #[test]fn bypass_is_sample_exact(){
        let data=vec![0.1,-0.2,0.3,-0.4];
        let eq=Equalizer::new(buffer(data.clone()),EqControl::default());
        assert_eq!(eq.collect::<Vec<_>>(),data);
    }
    #[test]fn independent_channels_and_bounded_output(){
        let control=EqControl::default();control.set(EqConfig{enabled:true,gains:[12;5]}).unwrap();
        let data=(0..4800).flat_map(|i|[((i as f64*0.1).sin()) as Sample,0.]).collect();
        let output=Equalizer::new(buffer(data),control).collect::<Vec<_>>();
        assert!(output.iter().all(|x|x.is_finite()&&x.abs()<=1.));
        assert!(output.iter().skip(1).step_by(2).all(|x|*x==0.));
        assert!(output.iter().step_by(2).any(|x|x.abs()>0.01));
    }
    #[test]fn peaking_filter_changes_center_frequency(){
        fn rms(freq:f64)->f64{
            let c=Coeff::peak(48000,1000.,12);let mut d=Delay::default();
            ((0..48000).map(|i|d.run(c,(2.*std::f64::consts::PI*freq*i as f64/48000.).sin()).powi(2)).sum::<f64>()/48000.).sqrt()
        }
        assert!(rms(1000.)>rms(100.)*3.);
    }
}
