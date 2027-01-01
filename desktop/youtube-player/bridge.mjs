// Isolated player transport: no Tauri IPC, credentials or application storage.
export function validTicket(t) {
  return !!t && Number.isSafeInteger(t.generation) && t.generation > 0
    && Number.isSafeInteger(t.attempt) && t.attempt > 0;
}
export function sameTicket(a,b) {
  return validTicket(a) && validTicket(b) && a.generation === b.generation && a.attempt === b.attempt;
}
export function validStart(message) {
  return message?.type === 'start' && validTicket(message.ticket)
    && typeof message.videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(message.videoId)
    && message.eligible === true;
}
export function allowedHostMessage(event, parentWindow, parentOrigin) {
  return event.source === parentWindow && event.origin === parentOrigin;
}
export function stateEvent(state) {
  // Documented YT.PlayerState values.
  return state === 0 ? 'Ended' : state === 1 ? 'Playing' : state === 2 ? 'Paused' : null;
}
