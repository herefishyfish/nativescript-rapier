import {
  COMMAND_STRIDE,
  CommandType,
  EVENT_STRIDE,
  TRANSFORM_STRIDE,
  floatToBits,
} from '../common';

/**
 * 16 x 32-bit integer atomic header (64 bytes, one cache line) at the start
 * of the shared physics `SharedArrayBuffer`.
 */
export const HEADER_INT32_COUNT = 16 as const;
export const HEADER_BYTE_LENGTH = HEADER_INT32_COUNT * 4;

export enum SlabHeader {
  /** Double-buffer active page index (`0` or `1`). Flipped atomically by the worker. */
  ActivePage = 0,
  /** Monotonic simulation frame counter incremented after every step. */
  FrameSeq = 1,
  /** Number of currently awake dynamic bodies. */
  ActiveBodyCount = 2,
  /** Total live rigid bodies currently allocated in the world. */
  TotalBodyCount = 3,
  /** Event count written to Page 0 during its most recent publish. */
  Page0EventCount = 4,
  /** Event count written to Page 1 during its most recent publish. */
  Page1EventCount = 5,
  /** Lock-free command ring reserve cursor (incremented via `Atomics.compareExchange`). */
  CmdReserveHead = 6,
  /** Lock-free command ring commit cursor (advanced once payload words are written). */
  CmdCommitHead = 7,
  /** Command ring consumer tail advanced by the physics worker after draining. */
  CmdReadTail = 8,
  /** Worker lifecycle state (`0 = Init, 1 = Running, 2 = Paused, 3 = Stopped`). */
  WorkerState = 9,
  /** Duration of the last physics step in microseconds. */
  LastStepUs = 10,
  /** Configured maximum rigid bodies per transform page. */
  MaxBodies = 11,
  /** Configured command ring capacity (must be power of two). */
  CmdRingCapacity = 12,
  /** Configured maximum collision events per event page. */
  MaxEvents = 13,
  /** Fixed simulation frequency in Hz (60 or 120). */
  TargetHz = 14,
  /** Cumulative collision events observed since world creation or reset. */
  TotalCollisionEvents = 15,
}

export enum WorkerLifecycleState {
  Init = 0,
  Running = 1,
  Paused = 2,
  Stopped = 3,
}

export interface PhysicsSlabConfig {
  readonly maxBodies: number;
  readonly maxCommands: number;
  readonly maxEvents: number;
  readonly targetHz: number;
}

export interface SharedPhysicsSlab {
  readonly buffer: SharedArrayBuffer;
  readonly header: Int32Array;
  readonly transformPages: readonly [Float32Array, Float32Array];
  readonly eventPages: readonly [Uint32Array, Uint32Array];
  readonly cmdRingU32: Uint32Array;
  readonly cmdRingF32: Float32Array;
  readonly maxBodies: number;
  readonly cmdRingCapacity: number;
  readonly cmdRingMask: number;
  readonly maxEvents: number;
}

function nextPowerOfTwo(value: number): number {
  let v = Math.max(16, Math.floor(value));
  v -= 1;
  v |= v >> 1;
  v |= v >> 2;
  v |= v >> 4;
  v |= v >> 8;
  v |= v >> 16;
  return v + 1;
}

function align8(offset: number): number {
  return (offset + 7) & ~7;
}

export function computePhysicsSlabByteLength(config: PhysicsSlabConfig): {
  totalBytes: number;
  cmdRingCapacity: number;
  transformPage0Offset: number;
  transformPage1Offset: number;
  eventPage0Offset: number;
  eventPage1Offset: number;
  cmdRingOffset: number;
} {
  const cmdRingCapacity = nextPowerOfTwo(config.maxCommands);
  const transformPageBytes = config.maxBodies * TRANSFORM_STRIDE * 4;
  const eventPageBytes = config.maxEvents * EVENT_STRIDE * 4;
  const cmdRingBytes = cmdRingCapacity * COMMAND_STRIDE * 4;

  const transformPage0Offset = align8(HEADER_BYTE_LENGTH);
  const transformPage1Offset = align8(transformPage0Offset + transformPageBytes);
  const eventPage0Offset = align8(transformPage1Offset + transformPageBytes);
  const eventPage1Offset = align8(eventPage0Offset + eventPageBytes);
  const cmdRingOffset = align8(eventPage1Offset + eventPageBytes);
  const totalBytes = align8(cmdRingOffset + cmdRingBytes);

  return {
    totalBytes,
    cmdRingCapacity,
    transformPage0Offset,
    transformPage1Offset,
    eventPage0Offset,
    eventPage1Offset,
    cmdRingOffset,
  };
}

export function createPhysicsSlab(config: PhysicsSlabConfig): SharedPhysicsSlab {
  if (typeof SharedArrayBuffer === 'undefined') {
    throw new Error('SharedArrayBuffer is not available in this JavaScript runtime.');
  }
  const layout = computePhysicsSlabByteLength(config);
  const buffer = new SharedArrayBuffer(layout.totalBytes);
  const header = new Int32Array(buffer, 0, HEADER_INT32_COUNT);

  Atomics.store(header, SlabHeader.ActivePage, 0);
  Atomics.store(header, SlabHeader.FrameSeq, 0);
  Atomics.store(header, SlabHeader.ActiveBodyCount, 0);
  Atomics.store(header, SlabHeader.TotalBodyCount, 0);
  Atomics.store(header, SlabHeader.Page0EventCount, 0);
  Atomics.store(header, SlabHeader.Page1EventCount, 0);
  Atomics.store(header, SlabHeader.CmdReserveHead, 0);
  Atomics.store(header, SlabHeader.CmdCommitHead, 0);
  Atomics.store(header, SlabHeader.CmdReadTail, 0);
  Atomics.store(header, SlabHeader.WorkerState, WorkerLifecycleState.Init);
  Atomics.store(header, SlabHeader.LastStepUs, 0);
  Atomics.store(header, SlabHeader.MaxBodies, config.maxBodies);
  Atomics.store(header, SlabHeader.CmdRingCapacity, layout.cmdRingCapacity);
  Atomics.store(header, SlabHeader.MaxEvents, config.maxEvents);
  Atomics.store(header, SlabHeader.TargetHz, config.targetHz);
  Atomics.store(header, SlabHeader.TotalCollisionEvents, 0);

  return attachPhysicsSlab(buffer);
}

export function attachPhysicsSlab(buffer: SharedArrayBuffer): SharedPhysicsSlab {
  const header = new Int32Array(buffer, 0, HEADER_INT32_COUNT);
  const maxBodies = Atomics.load(header, SlabHeader.MaxBodies);
  const cmdRingCapacity = Atomics.load(header, SlabHeader.CmdRingCapacity);
  const maxEvents = Atomics.load(header, SlabHeader.MaxEvents);
  const targetHz = Atomics.load(header, SlabHeader.TargetHz);

  const layout = computePhysicsSlabByteLength({
    maxBodies,
    maxCommands: cmdRingCapacity,
    maxEvents,
    targetHz,
  });

  const transformPageLen = maxBodies * TRANSFORM_STRIDE;
  const eventPageLen = maxEvents * EVENT_STRIDE;
  const cmdWordLen = cmdRingCapacity * COMMAND_STRIDE;

  const transformPage0 = new Float32Array(buffer, layout.transformPage0Offset, transformPageLen);
  const transformPage1 = new Float32Array(buffer, layout.transformPage1Offset, transformPageLen);
  const eventPage0 = new Uint32Array(buffer, layout.eventPage0Offset, eventPageLen);
  const eventPage1 = new Uint32Array(buffer, layout.eventPage1Offset, eventPageLen);
  const cmdRingU32 = new Uint32Array(buffer, layout.cmdRingOffset, cmdWordLen);
  const cmdRingF32 = new Float32Array(buffer, layout.cmdRingOffset, cmdWordLen);

  return {
    buffer,
    header,
    transformPages: [transformPage0, transformPage1] as const,
    eventPages: [eventPage0, eventPage1] as const,
    cmdRingU32,
    cmdRingF32,
    maxBodies,
    cmdRingCapacity,
    cmdRingMask: cmdRingCapacity - 1,
    maxEvents,
  };
}

/**
 * Lock-free command push using `Atomics.compareExchange` so multiple producers
 * or main-thread bursts never overwrite unread commands or publish torn payloads.
 */
export function enqueueRingCommand(
  slab: SharedPhysicsSlab,
  cmdType: CommandType,
  slotOrParam: number,
  arg0: number,
  arg1: number,
  arg2: number,
  arg3: number
): boolean {
  const { header, cmdRingCapacity, cmdRingMask, cmdRingU32, cmdRingF32 } = slab;

  let reserved: number;
  while (true) {
    const head = Atomics.load(header, SlabHeader.CmdReserveHead);
    const tail = Atomics.load(header, SlabHeader.CmdReadTail);
    const used = (head - tail) | 0;
    if (used >= cmdRingCapacity) {
      return false;
    }
    const next = (head + 1) | 0;
    if (Atomics.compareExchange(header, SlabHeader.CmdReserveHead, head, next) === head) {
      reserved = head;
      break;
    }
  }

  const slotIndex = reserved & cmdRingMask;
  const base = slotIndex * COMMAND_STRIDE;
  cmdRingU32[base] = cmdType;
  cmdRingU32[base + 1] = slotOrParam >>> 0;
  cmdRingF32[base + 2] = arg0;
  cmdRingF32[base + 3] = arg1;
  cmdRingF32[base + 4] = arg2;
  cmdRingF32[base + 5] = arg3;

  // Publish sequentially so the consumer never observes an uncommitted gap.
  const nextCommit = (reserved + 1) | 0;
  while (Atomics.compareExchange(header, SlabHeader.CmdCommitHead, reserved, nextCommit) !== reserved) {
    // Yield briefly in the rare multi-producer overlap window.
  }

  return true;
}

export function enqueueRadialImpulseCommand(
  slab: SharedPhysicsSlab,
  originX: number,
  originY: number,
  originZ: number,
  radius: number,
  strength: number
): boolean {
  return enqueueRingCommand(
    slab,
    CommandType.RadialImpulse,
    floatToBits(radius),
    originX,
    originY,
    originZ,
    strength
  );
}

/**
 * Drains committed ring commands into a contiguous scratch buffer (`Uint32Array`)
 * passed directly to `RapierWorld.stepInto(...)`. Zero allocations.
 */
export function drainRingCommands(
  slab: SharedPhysicsSlab,
  scratchWords: Uint32Array,
  maxDrain: number
): number {
  const { header, cmdRingMask, cmdRingU32 } = slab;
  const tail = Atomics.load(header, SlabHeader.CmdReadTail);
  const committed = Atomics.load(header, SlabHeader.CmdCommitHead);
  const available = (committed - tail) | 0;
  if (available <= 0) {
    return 0;
  }

  const count = available < maxDrain ? available : maxDrain;
  for (let i = 0; i < count; i++) {
    const srcSlot = (tail + i) & cmdRingMask;
    const srcBase = srcSlot * COMMAND_STRIDE;
    const dstBase = i * COMMAND_STRIDE;
    scratchWords[dstBase] = cmdRingU32[srcBase];
    scratchWords[dstBase + 1] = cmdRingU32[srcBase + 1];
    scratchWords[dstBase + 2] = cmdRingU32[srcBase + 2];
    scratchWords[dstBase + 3] = cmdRingU32[srcBase + 3];
    scratchWords[dstBase + 4] = cmdRingU32[srcBase + 4];
    scratchWords[dstBase + 5] = cmdRingU32[srcBase + 5];
  }

  Atomics.store(header, SlabHeader.CmdReadTail, (tail + count) | 0);
  return count;
}

export function getActiveTransformPage(slab: SharedPhysicsSlab): Float32Array {
  const page = Atomics.load(slab.header, SlabHeader.ActivePage) & 1;
  return slab.transformPages[page];
}

export function getActiveEventPage(slab: SharedPhysicsSlab): {
  events: Uint32Array;
  count: number;
} {
  const page = Atomics.load(slab.header, SlabHeader.ActivePage) & 1;
  const count = Atomics.load(
    slab.header,
    page === 0 ? SlabHeader.Page0EventCount : SlabHeader.Page1EventCount
  );
  return { events: slab.eventPages[page], count };
}
