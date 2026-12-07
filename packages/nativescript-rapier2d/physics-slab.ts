import {
  COMMAND_STRIDE,
  CommandType,
  EVENT_STRIDE,
  TRANSFORM_2D_STRIDE,
  floatToBits,
} from './common';

export const HEADER_INT32_COUNT = 16 as const;
export const HEADER_BYTE_LENGTH = HEADER_INT32_COUNT * 4;

export enum SlabHeader {
  ActivePage = 0,
  FrameSeq = 1,
  ActiveBodyCount = 2,
  TotalBodyCount = 3,
  Page0EventCount = 4,
  Page1EventCount = 5,
  CmdReserveHead = 6,
  CmdCommitHead = 7,
  CmdReadTail = 8,
  WorkerState = 9,
  LastStepUs = 10,
  MaxBodies = 11,
  CmdRingCapacity = 12,
  MaxEvents = 13,
  TargetHz = 14,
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

export interface SharedPhysicsSlab2D {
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

export function computePhysicsSlab2DByteLength(config: PhysicsSlabConfig): {
  totalBytes: number;
  cmdRingCapacity: number;
  transformPage0Offset: number;
  transformPage1Offset: number;
  eventPage0Offset: number;
  eventPage1Offset: number;
  cmdRingOffset: number;
} {
  const cmdRingCapacity = nextPowerOfTwo(config.maxCommands);
  const transformPageBytes = config.maxBodies * TRANSFORM_2D_STRIDE * 4;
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

export function createPhysicsSlab2D(config: PhysicsSlabConfig): SharedPhysicsSlab2D {
  if (typeof SharedArrayBuffer === 'undefined') {
    throw new Error('SharedArrayBuffer is not available in this JavaScript runtime.');
  }
  const layout = computePhysicsSlab2DByteLength(config);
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

  return attachPhysicsSlab2D(buffer);
}

export function attachPhysicsSlab2D(buffer: SharedArrayBuffer): SharedPhysicsSlab2D {
  const header = new Int32Array(buffer, 0, HEADER_INT32_COUNT);
  const maxBodies = Atomics.load(header, SlabHeader.MaxBodies);
  const cmdRingCapacity = Atomics.load(header, SlabHeader.CmdRingCapacity);
  const maxEvents = Atomics.load(header, SlabHeader.MaxEvents);
  const targetHz = Atomics.load(header, SlabHeader.TargetHz);

  const layout = computePhysicsSlab2DByteLength({
    maxBodies,
    maxCommands: cmdRingCapacity,
    maxEvents,
    targetHz,
  });

  const transformPageLen = maxBodies * TRANSFORM_2D_STRIDE;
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

export function enqueueRingCommand2D(
  slab: SharedPhysicsSlab2D,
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

  const nextCommit = (reserved + 1) | 0;
  while (Atomics.compareExchange(header, SlabHeader.CmdCommitHead, reserved, nextCommit) !== reserved) {
    // Wait for prior concurrent producer to commit.
  }

  return true;
}

export function enqueueRadialImpulse2DCommand(
  slab: SharedPhysicsSlab2D,
  originX: number,
  originY: number,
  radius: number,
  strength: number
): boolean {
  return enqueueRingCommand2D(
    slab,
    CommandType.RadialImpulse,
    floatToBits(radius),
    originX,
    originY,
    0,
    strength
  );
}

export function getActiveTransformPage2D(slab: SharedPhysicsSlab2D): Float32Array {
  const page = Atomics.load(slab.header, SlabHeader.ActivePage) & 1;
  return slab.transformPages[page];
}

export function getActiveEventPage2D(slab: SharedPhysicsSlab2D): {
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
