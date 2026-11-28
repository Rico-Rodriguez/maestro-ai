import type { MidiAccessState, MidiDeviceInfo, NoteInput } from './types';

type NoteListener = (event: NoteInput) => void;
type StateListener = (state: MidiAccessState, devices: MidiDeviceInfo[]) => void;

const MIDI_NOTE_REFRACTORY_MS = 45;

function midiRequest() {
  return globalThis.__maestroRequestMIDIAccess ?? globalThis.navigator?.requestMIDIAccess?.bind(navigator);
}

export class MidiInputController {
  private access: MIDIAccess | null = null;
  private state: MidiAccessState = 'unknown';
  private devices: MidiDeviceInfo[] = [];
  private noteListeners = new Set<NoteListener>();
  private stateListeners = new Set<StateListener>();
  private inFlight: Promise<MidiAccessState> | null = null;
  // Incremented on dispose() so in-flight requestMIDIAccess resolutions from a prior StrictMode mount become no-ops.
  private epoch = 0;
  private heldPitches = new Set<number>();
  private lastNoteOnMs = new Map<number, number>();

  subscribe(listener: NoteListener): () => void {
    this.noteListeners.add(listener);
    return () => {
      this.noteListeners.delete(listener);
    };
  }

  onStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    listener(this.state, this.devices);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  getState(): MidiAccessState {
    return this.state;
  }

  getScanMessage(): string | undefined {
    return (this.access as (MIDIAccess & { scanMessage?: string }) | null)?.scanMessage;
  }

  getDevices(): MidiDeviceInfo[] {
    return this.devices;
  }

  async probeIfPermitted(): Promise<MidiAccessState> {
    if (!midiRequest()) {
      this.setState('unsupported', []);
      return 'unsupported';
    }

    if (globalThis.__maestroNativeMidi) {
      return this.connect({ interactive: false });
    }

    if (!navigator.permissions || typeof navigator.permissions.query !== 'function') {
      return this.state;
    }

    const callEpoch = this.epoch;
    try {
      const status = await navigator.permissions.query({ name: 'midi' as PermissionName });
      if (callEpoch !== this.epoch) return this.state;
      if (status.state === 'granted') {
        return this.connect();
      }
      if (status.state === 'denied') {
        this.setState('denied', []);
        return 'denied';
      }
      return this.state;
    } catch {
      return this.state;
    }
  }

  async connect(options?: { interactive?: boolean; presentBluetooth?: boolean }): Promise<MidiAccessState> {
    const request = midiRequest();
    if (!request) {
      this.setState('unsupported', []);
      return 'unsupported';
    }

    const interactive = options?.interactive ?? true;
    const isNativeMidi = Boolean(globalThis.__maestroNativeMidi);

    if (this.access && !(interactive && isNativeMidi)) {
      this.syncInputs();
      this.setState('ready', this.devices);
      return 'ready';
    }

    if (this.inFlight && !(interactive && isNativeMidi)) {
      return this.inFlight;
    }

    const callEpoch = this.epoch;
    const midiOptions = (
      isNativeMidi ? { sysex: false, ...(interactive && !options?.presentBluetooth ? { rescan: true } : {}), presentBluetooth: options?.presentBluetooth === true } : { sysex: false }
    ) as MIDIOptions;
    const pending = request(midiOptions)
      .then((access): MidiAccessState => {
        if (callEpoch !== this.epoch) {
          return this.state;
        }
        this.access = access;
        access.onstatechange = () => {
          if (callEpoch !== this.epoch) return;
          this.syncInputs();
        };
        this.syncInputs();
        return 'ready';
      })
      .catch((err: unknown): MidiAccessState => {
        if (callEpoch !== this.epoch) {
          return this.state;
        }
        const name = err instanceof Error ? err.name : '';
        const nextState: MidiAccessState =
          name === 'SecurityError' || name === 'NotAllowedError' ? 'denied' : 'unsupported';
        this.setState(nextState, []);
        return nextState;
      })
      .finally(() => {
        if (this.inFlight === pending) {
          this.inFlight = null;
        }
      });

    this.inFlight = pending;
    return pending;
  }

  dispose(): void {
    this.epoch += 1;
    this.inFlight = null;
    if (this.access) {
      this.access.onstatechange = null;
      this.access.inputs.forEach((input) => {
        input.onmidimessage = null;
      });
      this.access = null;
    }
    this.devices = [];
    this.heldPitches.clear();
    this.lastNoteOnMs.clear();
    this.noteListeners.clear();
    this.stateListeners.clear();
  }

  private syncInputs(): void {
    if (!this.access) return;
    const inputs = Array.from(this.access.inputs.values());
    if (inputs.length === 0) {
      this.heldPitches.clear();
      this.lastNoteOnMs.clear();
    }
    const nextDevices: MidiDeviceInfo[] = inputs.map((input) => ({
      id: input.id,
      name: input.name || 'MIDI keyboard',
      manufacturer: input.manufacturer || 'Generic MIDI',
      state: input.state,
    }));
    inputs.forEach((input) => {
      input.onmidimessage = (msg) => this.handleMidiMessage(msg);
    });
    this.setState('ready', nextDevices);
  }

  private handleMidiMessage(msg: MIDIMessageEvent): void {
    const data = msg.data;
    if (!data || data.length < 2) return;

    const status = data[0];
    if (status >= 0xf0) return;

    const cmd = status & 0xf0;
    const data1 = data[1];
    const data2 = data.length > 2 ? data[2] : 0;
    const timeMs = performance.now();

    if (cmd === 0x90 && data2 > 0) {
      if (this.heldPitches.has(data1)) return;
      const prevOn = this.lastNoteOnMs.get(data1) ?? -Infinity;
      if (timeMs - prevOn < MIDI_NOTE_REFRACTORY_MS) return;
      this.heldPitches.add(data1);
      this.lastNoteOnMs.set(data1, timeMs);
      this.emitNote({ kind: 'on', pitch: data1, velocity: data2, source: 'midi', timeMs });
    } else if (cmd === 0x80 || (cmd === 0x90 && data2 === 0)) {
      if (!this.heldPitches.has(data1)) return;
      this.heldPitches.delete(data1);
      this.emitNote({ kind: 'off', pitch: data1, source: 'midi', timeMs });
    } else if (cmd === 0xb0 && data1 === 64) {
      this.emitNote({ kind: 'sustain', down: data2 >= 64, source: 'midi', timeMs });
    }
  }

  private emitNote(event: NoteInput): void {
    this.noteListeners.forEach((listener) => listener(event));
  }

  private setState(nextState: MidiAccessState, nextDevices: MidiDeviceInfo[]): void {
    this.state = nextState;
    this.devices = nextDevices;
    this.stateListeners.forEach((listener) => listener(nextState, nextDevices));
  }
}
