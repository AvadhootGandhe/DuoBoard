export const LIMITS = {
  participantsPerRoom: 2,
  pointsPerOp: 5_000,
  splitPointThreshold: 4_800,
  pointsPerUpdate: 64,
  opsPerRoom: 5_000,
  totalPointsPerRoom: 200_000,
  coordinateRange: 100_000,
  incomingSocketBytes: 256 * 1024,
  updateRatePerSecond: 60,
  cursorRatePerSecond: 30,
  createRatePerMinute: 10,
  joinRatePerMinute: 30,
  disconnectSeatHoldMs: 90_000,
  idleRoomExpiryMs: 24 * 60 * 60 * 1000,
  neverJoinedExpiryMs: 60 * 60 * 1000,
  tombstoneExpiryMs: 7 * 24 * 60 * 60 * 1000,
  liveRoomsPerServer: 5_000
} as const;
