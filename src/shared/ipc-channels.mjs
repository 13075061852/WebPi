/**
 * Canonical IPC channel groups shared across main, preload and verification tests.
 *
 * @typedef {'win:minimize'|'win:maximize'|'win:close'|'halo:live-audio'|'halo:live-interrupt'|'halo:live-captions'} IpcSendChannel
 * @typedef {'halo:app-update'|'halo:website-zoom'|'halo:environment-progress'|'halo:environment-repair-progress'|'halo:live-event'|'halo:pty-out'|'halo:pty-exit'|'halo:state'|'pi:event'|'halo:error'|'halo:winstate'|'halo:tree-changed'|'halo:startup-progress'} IpcEventChannel
 */

/** @type {readonly IpcSendChannel[]} */
export const IPC_SEND_CHANNELS = Object.freeze([
  'win:minimize',
  'win:maximize',
  'win:close',
  'halo:live-audio',
  'halo:live-interrupt',
  'halo:live-captions',
]);

/** @type {readonly IpcEventChannel[]} */
export const IPC_EVENT_CHANNELS = Object.freeze([
  'halo:app-update',
  'halo:website-zoom',
  'halo:environment-progress',
  'halo:environment-repair-progress',
  'halo:live-event',
  'halo:pty-out',
  'halo:pty-exit',
  'halo:state',
  'pi:event',
  'halo:error',
  'halo:winstate',
  'halo:tree-changed',
  'halo:startup-progress',
]);
