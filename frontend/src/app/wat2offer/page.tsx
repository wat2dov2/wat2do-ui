import type { Metadata } from "next";
import NotFound from "@/app/not-found";
import { getStrangersOffer } from "@/features/premium/api/premium.server";
import { careerPageMetadata, careerTabTitle } from "@/features/premium/lib/careerPageMetadata";
import en from "@/features/premium/locales/en.json";
import { CareerPage } from "@/features/premium/pages/CareerPage";

export const metadata: Metadata = careerPageMetadata({
  tab: careerTabTitle(en.premium.name),
  title: `${en.premium.name}: ${en.premium.question.title}`,
  description: "Career events at other schools, and which ones you can go to.",
});

export default async function CareerRoute() {
  return <CareerPage notFound={<NotFound />} strangersOffer={await getStrangersOffer()} />;
}
