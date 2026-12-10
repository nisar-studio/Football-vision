import {
  AnimationState,
  type MatchDetailResponse,
  type MatchEvent,
  type MatchFrameChunkPayload,
  type MatchTickFrame,
  TeamSide,
} from "../types/matchContract";
import { STARTING_TWENTY_TWO } from "../engine3d/entities/formationPresets";

const TAU = Math.PI * 2;
const TELEPORT_SNAP_DIST_SQ = 64.0; // > 8m in 0.1s (80 m/s) indicates kickoff/restart reset

export interface InterpolatedPlayerState {
  playerId: string;
  team: TeamSide;
  jerseyNumber: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  speed: number;
  yaw: number;
  animationState: AnimationState;
  hasBall: boolean;
  stamina: number;
}

export interface InterpolatedBallState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  inPlay: boolean;
}

export interface InterpolatedMatchState {
  valid: boolean;
  matchId: string | null;
  tick: number;
  alpha: number;
  timeSeconds: number;
  period: number;
  matchClockSeconds: number;
  homeScore: number;
  awayScore: number;
  ball: InterpolatedBallState;
  players: Map<string, InterpolatedPlayerState>;
}

function createEmptyPlayerSlot(
  playerId: string,
  team: TeamSide,
  jerseyNumber: number
): InterpolatedPlayerState {
  return {
    playerId,
    team,
    jerseyNumber,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    speed: 0,
    yaw: 0,
    animationState: AnimationState.IDLE,
    hasBall: false,
    stamina: 1,
  };
}

export function createInterpolatedMatchState(): InterpolatedMatchState {
  const players = new Map<string, InterpolatedPlayerState>();
  for (let i = 0; i < STARTING_TWENTY_TWO.length; i += 1) {
    const p = STARTING_TWENTY_TWO[i];
    players.set(p.id, createEmptyPlayerSlot(p.id, p.team, p.jerseyNumber));
  }

  return {
    valid: false,
    matchId: null,
    tick: 0,
    alpha: 0,
    timeSeconds: 0,
    period: 1,
    matchClockSeconds: 0,
    homeScore: 0,
    awayScore: 0,
    ball: {
      x: 0,
      y: 0.11,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      wx: 0,
      wy: 0,
      wz: 0,
      inPlay: true,
    },
    players,
  };
}

/** Module-level zero-allocation target updated once per R3F frame before entities read it. */
export const SHARED_INTERPOLATED_FRAME: InterpolatedMatchState =
  createInterpolatedMatchState();

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function shortestAngleLerp(a: number, b: number, t: number): number {
  let diff = (b - a) % TAU;
  if (diff > Math.PI) diff -= TAU;
  if (diff < -Math.PI) diff += TAU;
  return a + diff * t;
}

class MatchFrameBuffer {
  private matchId: string | null = null;
  private frameRateHz = 10;
  private durationSeconds = 0;
  private maxLoadedTick = -1;
  private framesByTick = new Map<number, MatchTickFrame>();
  private loadedChunks = new Set<number>();
  private detail: MatchDetailResponse | null = null;
  private events: MatchEvent[] = [];

  reset(
    matchId: string | null = null,
    frameRateHz = 10,
    durationSeconds = 0
  ): void {
    this.matchId = matchId;
    this.frameRateHz = Math.max(1, frameRateHz);
    this.durationSeconds = Math.max(0, durationSeconds);
    this.maxLoadedTick = -1;
    this.framesByTick.clear();
    this.loadedChunks.clear();
    this.detail = null;
    this.events = [];
    SHARED_INTERPOLATED_FRAME.valid = false;
    SHARED_INTERPOLATED_FRAME.matchId = matchId;
  }

  setMatchContext(
    detail: MatchDetailResponse,
    events: MatchEvent[],
    outTarget: InterpolatedMatchState = SHARED_INTERPOLATED_FRAME
  ): void {
    this.detail = detail;
    this.events = events;
    this.matchId = detail.match.match_id;
    this.frameRateHz = Math.max(1, detail.match.frame_rate_hz);
    this.durationSeconds = Math.max(0, detail.match.duration_seconds);

    // Pre-allocate player slots outside useFrame so render loop allocates zero objects.
    for (let i = 0; i < detail.players.length; i += 1) {
      const player = detail.players[i];
      if (!outTarget.players.has(player.player_id)) {
        outTarget.players.set(
          player.player_id,
          createEmptyPlayerSlot(
            player.player_id,
            player.team,
            player.jersey_number
          )
        );
      }
    }
  }

  ingestChunks(
    chunks: MatchFrameChunkPayload[],
    outTarget: InterpolatedMatchState = SHARED_INTERPOLATED_FRAME
  ): void {
    for (let c = 0; c < chunks.length; c += 1) {
      const chunk = chunks[c];
      this.loadedChunks.add(chunk.chunk_index);
      for (let f = 0; f < chunk.frames.length; f += 1) {
        const frame = chunk.frames[f];
        this.framesByTick.set(frame.tick, frame);
        if (frame.tick > this.maxLoadedTick) {
          this.maxLoadedTick = frame.tick;
        }
        for (let p = 0; p < frame.players.length; p += 1) {
          const pf = frame.players[p];
          if (!outTarget.players.has(pf.player_id)) {
            outTarget.players.set(
              pf.player_id,
              createEmptyPlayerSlot(pf.player_id, pf.team, pf.jersey_number)
            );
          }
        }
      }
    }
  }

  getMatchId(): string | null {
    return this.matchId;
  }

  getFrameRateHz(): number {
    return this.frameRateHz;
  }

  getDurationSeconds(): number {
    return this.durationSeconds;
  }

  getMaxLoadedTick(): number {
    return this.maxLoadedTick;
  }

  getLoadedFrameCount(): number {
    return this.framesByTick.size;
  }

  getLoadedChunkCount(): number {
    return this.loadedChunks.size;
  }

  hasTick(tick: number): boolean {
    return this.framesByTick.has(tick);
  }

  getFrameAtTick(tick: number): MatchTickFrame | undefined {
    return this.framesByTick.get(tick);
  }

  getDetail(): MatchDetailResponse | null {
    return this.detail;
  }

  getEvents(): readonly MatchEvent[] {
    return this.events;
  }
}

export const frameBuffer = new MatchFrameBuffer();

/**
 * Pure interpolation helper between keyframe tick N and tick N+1.
 * Mutates `outTarget` in place using pre-allocated player slots (zero GC inside useFrame).
 */
export function sampleInterpolatedFrame(
  timeSeconds: number,
  outTarget: InterpolatedMatchState = SHARED_INTERPOLATED_FRAME
): InterpolatedMatchState {
  if (frameBuffer.getLoadedFrameCount() === 0 || frameBuffer.getMaxLoadedTick() < 0) {
    outTarget.valid = false;
    return outTarget;
  }

  const hz = frameBuffer.getFrameRateHz();
  const maxTick = frameBuffer.getMaxLoadedTick();
  const clampedTime = Math.max(0, timeSeconds);
  const exactTick = clampedTime * hz;

  let tickA = Math.min(maxTick, Math.floor(exactTick));
  let frameA = frameBuffer.getFrameAtTick(tickA);
  if (!frameA) {
    // Fallback to nearest earlier loaded tick if streaming chunks ahead.
    while (tickA > 0 && !frameA) {
      tickA -= 1;
      frameA = frameBuffer.getFrameAtTick(tickA);
    }
    if (!frameA) {
      outTarget.valid = false;
      return outTarget;
    }
  }

  const tickB = Math.min(maxTick, tickA + 1);
  const frameB = frameBuffer.getFrameAtTick(tickB) ?? frameA;
  const alpha =
    frameB === frameA ? 0 : Math.min(1, Math.max(0, exactTick - frameA.tick));

  outTarget.valid = true;
  outTarget.matchId = frameA.match_id;
  outTarget.tick = alpha >= 0.5 ? frameB.tick : frameA.tick;
  outTarget.alpha = alpha;
  outTarget.timeSeconds = clampedTime;
  outTarget.period = frameA.period;
  outTarget.matchClockSeconds = lerp(
    frameA.match_clock_seconds,
    frameB.match_clock_seconds,
    alpha
  );
  outTarget.homeScore = alpha >= 0.5 ? frameB.home_score : frameA.home_score;
  outTarget.awayScore = alpha >= 0.5 ? frameB.away_score : frameA.away_score;

  // Ball interpolation with teleport snap guard on kickoff/restart resets
  const ballA = frameA.ball;
  const ballB = frameB.ball;
  const bdx = ballB.position.x - ballA.position.x;
  const bdy = ballB.position.y - ballA.position.y;
  const bdz = ballB.position.z - ballA.position.z;
  const ballJumpSq = bdx * bdx + bdy * bdy + bdz * bdz;
  const ballT = ballJumpSq > TELEPORT_SNAP_DIST_SQ ? (alpha >= 0.5 ? 1 : 0) : alpha;

  const outBall = outTarget.ball;
  outBall.x = lerp(ballA.position.x, ballB.position.x, ballT);
  outBall.y = Math.max(0.11, lerp(ballA.position.y, ballB.position.y, ballT));
  outBall.z = lerp(ballA.position.z, ballB.position.z, ballT);
  outBall.vx = lerp(ballA.velocity.x, ballB.velocity.x, ballT);
  outBall.vy = lerp(ballA.velocity.y, ballB.velocity.y, ballT);
  outBall.vz = lerp(ballA.velocity.z, ballB.velocity.z, ballT);
  outBall.wx = lerp(ballA.spin.x, ballB.spin.x, ballT);
  outBall.wy = lerp(ballA.spin.y, ballB.spin.y, ballT);
  outBall.wz = lerp(ballA.spin.z, ballB.spin.z, ballT);
  outBall.inPlay = alpha >= 0.5 ? ballB.in_play : ballA.in_play;

  // Player interpolation by player_id without per-frame allocations
  const playersA = frameA.players;
  const playersB = frameB.players;

  for (let i = 0; i < playersA.length; i += 1) {
    const pa = playersA[i];
    // Match order usually identical across frames; fallback linear scan over max 22 items if needed
    let pb = playersB[i];
    if (!pb || pb.player_id !== pa.player_id) {
      pb = pa;
      for (let j = 0; j < playersB.length; j += 1) {
        if (playersB[j].player_id === pa.player_id) {
          pb = playersB[j];
          break;
        }
      }
    }

    let slot = outTarget.players.get(pa.player_id);
    if (!slot) {
      slot = createEmptyPlayerSlot(pa.player_id, pa.team, pa.jersey_number);
      outTarget.players.set(pa.player_id, slot);
    }

    const pdx = pb.position.x - pa.position.x;
    const pdz = pb.position.z - pa.position.z;
    const playerJumpSq = pdx * pdx + pdz * pdz;
    const pT =
      playerJumpSq > TELEPORT_SNAP_DIST_SQ ? (alpha >= 0.5 ? 1 : 0) : alpha;

    slot.team = pa.team;
    slot.jerseyNumber = pa.jersey_number;
    slot.x = lerp(pa.position.x, pb.position.x, pT);
    slot.y = lerp(pa.position.y, pb.position.y, pT);
    slot.z = lerp(pa.position.z, pb.position.z, pT);
    slot.vx = lerp(pa.velocity.x, pb.velocity.x, pT);
    slot.vy = lerp(pa.velocity.y, pb.velocity.y, pT);
    slot.vz = lerp(pa.velocity.z, pb.velocity.z, pT);
    slot.speed = Math.hypot(slot.vx, slot.vz);
    slot.yaw = shortestAngleLerp(pa.facing_yaw_rad, pb.facing_yaw_rad, pT);
    slot.animationState =
      alpha >= 0.5 ? pb.animation_state : pa.animation_state;
    slot.hasBall = alpha >= 0.5 ? pb.has_ball : pa.has_ball;
    slot.stamina = lerp(pa.stamina, pb.stamina, pT);
  }

  return outTarget;
}
