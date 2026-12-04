/**
 * Game modes, objectives and challenges.
 */
export type GameMode =
  | 'freeroam'
  | 'crash'
  | 'drift'
  | 'timetrial'
  | 'challenge';

export interface Objective {
  id: string;
  text: string;
  progress: number;
  target: number;
  done: boolean;
}

export interface Challenge {
  id: string;
  name: string;
  description: string;
  vehicle: string;
  map: string;
  objective: string;
  target: number;
  reward: string;
}

export const CHALLENGES: Challenge[] = [
  {
    id: 'first-crash',
    name: 'First Impact',
    description: 'Crash into something at over 40 km/h.',
    vehicle: 'hatch',
    map: 'crasharena',
    objective: 'Reach 40 km/h and hit a wall',
    target: 40,
    reward: 'Unlocks the drift coupe',
  },
  {
    id: 'bus-crush',
    name: 'Under the Bus',
    description: 'Get hit by the school bus at speed.',
    vehicle: 'hatch',
    map: 'westcoast',
    objective: 'Impact the school bus above 60 km/h',
    target: 60,
    reward: 'Repairs your car',
  },
  {
    id: 'big-air',
    name: 'Big Air',
    description: 'Launch off a ramp and land on all four wheels.',
    vehicle: 'supercar',
    map: 'crasharena',
    objective: 'Air time of 2.5 seconds',
    target: 2.5,
    reward: 'Trophy',
  },
  {
    id: 'drift-king',
    name: 'Drift King',
    description: 'Score 9500 points in a single drift run.',
    vehicle: 'drift',
    map: 'industrial',
    objective: 'Reach 9500 drift points',
    target: 9500,
    reward: 'Gold rims',
  },
  {
    id: 'rally-hero',
    name: 'Rally Hero',
    description: 'Finish the mountain pass without a single panel tear.',
    vehicle: 'rally',
    map: 'westcoast',
    objective: 'Reach the pass with 0 damage',
    target: 1,
    reward: 'Podium',
  },
];

export interface ModeDefinition {
  id: GameMode;
  name: string;
  description: string;
  map: string;
  vehicle: string;
  objectives: { id: string; text: string; target: number }[];
}

export const MODES: Record<GameMode, ModeDefinition> = {
  freeroam: {
    id: 'freeroam',
    name: 'Free Roam',
    description: 'Explore the West Coast map, crash, drift and drive anywhere.',
    map: 'westcoast',
    vehicle: 'hatch',
    objectives: [
      { id: 'explore', text: 'Drive 5 km', target: 5000 },
      { id: 'crash', text: 'Crash 3 times', target: 3 },
    ],
  },
  crash: {
    id: 'crash',
    name: 'Crash Test',
    description: 'Test your car against walls, ramps and stacked wrecks.',
    map: 'crasharena',
    vehicle: 'muscle',
    objectives: [
      { id: 'impact', text: 'Land a 60 km/h impact', target: 60 },
      { id: 'destroys', text: 'Destroy 5 props', target: 5 },
    ],
  },
  drift: {
    id: 'drift',
    name: 'Drift Mode',
    description: 'Hold long slides and score points against the goal ladder.',
    map: 'industrial',
    vehicle: 'drift',
    objectives: [
      { id: 'score', text: 'Score 9500 points', target: 9500 },
      { id: 'combo', text: 'Reach a 3x combo', target: 3 },
    ],
  },
  timetrial: {
    id: 'timetrial',
    name: 'Time Trial',
    description: 'Race through the checkpoints as fast as you can.',
    map: 'westcoast',
    vehicle: 'sedan',
    objectives: [
      { id: 'checkpoints', text: 'Pass 8 checkpoints', target: 8 },
      { id: 'time', text: 'Finish under 2:30', target: 150 },
    ],
  },
  challenge: {
    id: 'challenge',
    name: 'Challenges',
    description: 'A list of stunt and demolition challenges to complete.',
    map: 'crasharena',
    vehicle: 'supercar',
    objectives: [{ id: 'complete', text: 'Complete a challenge', target: 1 }],
  },
};

export interface Checkpoint {
  position: [number, number, number];
  radius: number;
  index: number;
  passed: boolean;
  next: boolean;
}

/** Builds the checkpoint ring for the time trial around the map. */
export function buildCheckpoints(
  points: [number, number, number][],
  radius = 14,
): Checkpoint[] {
  return points.map((p, i) => ({
    position: p,
    radius,
    index: i,
    passed: false,
    next: i === 0,
  }));
}
