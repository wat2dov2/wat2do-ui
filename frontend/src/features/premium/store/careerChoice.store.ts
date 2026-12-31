import { create } from "zustand";
import type { StudentPlan } from "@/features/premium/api/premium.api";
import { readCareerField, type CareerField } from "@/features/premium/lib/careerFields";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { StorageService } from "@/shared/services/storageService";

interface CareerChoiceState {
  /** The offer they said they are after, kept in this browser until they sign out; null until they answer. */
  field: CareerField | null;
  /** The plan picked on the page, which every join button on it goes on to pay for. */
  plan: StudentPlan;
  setField: (field: CareerField) => void;
  setPlan: (plan: StudentPlan) => void;
}

export const useCareerChoiceStore = create<CareerChoiceState>((set) => ({
  field: readCareerField(StorageService.getItem<unknown>(STORAGE_KEYS.CAREER_FIELD, null)),
  plan: "month",
  setField: (field) => {
    StorageService.setItem(STORAGE_KEYS.CAREER_FIELD, field);
    set({ field });
  },
  setPlan: (plan) => set({ plan }),
}));

if (typeof window !== "undefined") {
  window.addEventListener("auth-user-logout", () => {
    StorageService.removeItem(STORAGE_KEYS.CAREER_FIELD);
    useCareerChoiceStore.setState({ field: null });
  });
}
