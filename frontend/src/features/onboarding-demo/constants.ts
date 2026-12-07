import type { PreviewEventData } from "@/features/auth/components/PreviewStyleEventCard";
import { Utensils } from "lucide-react";
import type { OnboardingDemoStep, SocialMode } from "./types";

export const ONBOARDING_DEMO_STEPS: OnboardingDemoStep[] = [
  "welcome",
  "campus_intent",
  "availability",
  "event_match",
  "radar_payoff",
  "build_week",
  "pro_unlock",
  "pro_challenge",
  "home",
];

export const PROGRESS_SEGMENTS = [
  { id: "start", label: "Start", steps: ["welcome"] as OnboardingDemoStep[] },
  {
    id: "personalize",
    label: "Personalize",
    steps: ["campus_intent", "availability"] as OnboardingDemoStep[],
  },
  {
    id: "discover",
    label: "Discover",
    steps: ["event_match", "radar_payoff", "build_week"] as OnboardingDemoStep[],
  },
  {
    id: "unlock",
    label: "Unlock",
    steps: ["pro_unlock", "pro_challenge", "home"] as OnboardingDemoStep[],
  },
] as const;

/** Option ids; each pill's label is `onboardingDemo.options.<group>.<id>`. */
export const SOURCE_OPTIONS = [
  "instagram",
  "friend",
  "clubExec",
  "orientation",
  "reddit",
  "discord",
  "search",
  "poster",
  "other",
] as const;

export const INTEREST_OPTIONS = [
  "freeFood",
  "meetPeople",
  "careerEvents",
  "tech",
  "arts",
  "culture",
  "sports",
  "studySessions",
  "volunteering",
  "parties",
  "chillSocials",
  "somethingRandom",
] as const;

export const AVAILABILITY_OPTIONS = [
  "tonight",
  "weekdaysAfterClass",
  "weekends",
  "lunchBreaks",
  "evenings",
  "flexible",
] as const;

export const SOCIAL_OPTIONS = ["solo", "friends", "meet_people"] as const satisfies readonly SocialMode[];

export type Source = (typeof SOURCE_OPTIONS)[number];
export type Interest = (typeof INTEREST_OPTIONS)[number];
export type Availability = (typeof AVAILABILITY_OPTIONS)[number];

/** Hardcoded demo events - labeled as preview content in the UI. */
export const DEMO_EVENTS: (PreviewEventData & { id: number })[] = [
  {
    id: 1,
    title: "Free Pizza & Board Games Night",
    org: "WUSA",
    category: "Social",
    image: "",
    date: "Thu, Jun 19",
    time: "6:00 PM",
    location: "SLC Great Hall",
    badges: [{ text: "Free food", icon: Utensils }],
  },
  {
    id: 2,
    title: "Startup Pitch Night",
    org: "Velocity",
    category: "Entrepreneurship",
    image: "",
    date: "Fri, Jun 20",
    time: "7:30 PM",
    location: "DC Library",
    badges: [],
  },
  {
    id: 3,
    title: "Intro to React Workshop",
    org: "WAT.ai",
    category: "Technology",
    image: "",
    date: "Wed, Jun 18",
    time: "5:00 PM",
    location: "MC 4026",
    badges: [{ text: "Workshop" }],
  },
  {
    id: 4,
    title: "Waterloo Jazz Ensemble",
    org: "FASS",
    category: "Music",
    image: "",
    date: "Sat, Jun 21",
    time: "8:00 PM",
    location: "Theatre of the Arts",
    badges: [],
  },
  {
    id: 5,
    title: "Career Fair Prep Clinic",
    org: "Co-op Office",
    category: "Career",
    image: "",
    date: "Mon, Jun 23",
    time: "12:00 PM",
    location: "TC 2218",
    badges: [],
  },
  {
    id: 6,
    title: "Intramural Volleyball Sign-up",
    org: "Athletics",
    category: "Sports",
    image: "",
    date: "Tue, Jun 24",
    time: "4:00 PM",
    location: "PAC Gym",
    badges: [],
  },
];

export const INTEREST_CATEGORY_MAP: Record<Interest, string[]> = {
  freeFood: ["Social"],
  meetPeople: ["Social", "Clubs"],
  careerEvents: ["Career"],
  tech: ["Technology"],
  arts: ["Arts", "Music"],
  culture: ["Cultural"],
  sports: ["Sports"],
  studySessions: ["Academic"],
  volunteering: ["Social"],
  parties: ["Social"],
  chillSocials: ["Social"],
  somethingRandom: ["Events"],
};
