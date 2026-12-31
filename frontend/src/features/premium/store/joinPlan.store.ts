import { create } from "zustand";
import type { StudentPlan } from "@/features/premium/api/premium.api";

interface JoinPlanState {
  plan: StudentPlan;
  setPlan: (plan: StudentPlan) => void;
}

/** The plan picked on the offer, which every join button on the page goes on to pay for. */
export const useJoinPlanStore = create<JoinPlanState>((set) => ({
  plan: "month",
  setPlan: (plan) => set({ plan }),
}));
