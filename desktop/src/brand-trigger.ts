export type ClickState={count:number;first:number;blockedUntil:number};
export const initialClicks:ClickState={count:0,first:0,blockedUntil:0};
export function brandClick(state:ClickState,now:number):{state:ClickState;trigger:boolean}{
  if(now<state.blockedUntil)return {state,trigger:false};
  const reset=state.count===0||now-state.first>4000;
  const count=reset?1:state.count+1;
  if(count===5)return {state:{count:0,first:0,blockedUntil:now+5000},trigger:true};
  return {state:{count,first:reset?now:state.first,blockedUntil:state.blockedUntil},trigger:false};
}
