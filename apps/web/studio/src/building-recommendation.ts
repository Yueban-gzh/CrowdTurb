export const BUILDING_COMPARISON = "crowdturb-building-comparison-2";
export const ORIGINAL_VIEW = "baseline";

export type BuildingRecommendation = {
  time_margin_s: number;
  completion_s: Record<string, number | null>;
  outcomes: Record<string, "improved" | "worsened" | "tradeoff" | "unchanged">;
  preferred: string[];
  fewest_remaining: string[];
  fastest: string[];
  lowest_congestion: string[];
};
