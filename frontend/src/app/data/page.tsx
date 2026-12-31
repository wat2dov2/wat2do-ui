import type { Metadata } from "next";
import NotFound from "@/app/not-found";
import { getStrangersOffer } from "@/features/premium/api/premium.server";
import { careerPageMetadata } from "@/features/premium/lib/careerPageMetadata";
import en from "@/features/premium/locales/en.json";
import { CareerDataPage } from "@/features/premium/pages/CareerDataPage";

export const metadata: Metadata = careerPageMetadata({
  tab: en.premium.data.name,
  title: en.premium.data.name,
  description: en.premium.data.title,
});

export default async function CareerDataRoute() {
  return <CareerDataPage notFound={<NotFound />} strangersOffer={await getStrangersOffer()} />;
}
