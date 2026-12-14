export const pickWeights = {
  relevance: 0.73,
  diversity: 0.15,
  shotType: 0.06,
  captureTime: 0.06,
  comparison: 0.85,
  assessedPhoto: 0.15,
} as const;

export const diversityWeights = { visual: 0.4, people: 0.5, tags: 0.1 } as const;
export const defaultPickWeights = { ...pickWeights, ...diversityWeights };
export type PickWeights = { [Signal in keyof typeof defaultPickWeights]: number };
