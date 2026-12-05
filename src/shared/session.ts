import type { SessionState } from './types';

export function createDefaultSession(): SessionState {
  return {
    baselineInput: '',
    currentInput: '',
    result: '',
    resultDirty: false,
    memoryEnabled: true,
    memoryResetPending: false,
    memory: [],
    references: [],
    versions: [],
    sessionExtraInstruction: '',
    sceneOverride: 'auto',
    outputLanguageOverride: 'auto'
  };
}
