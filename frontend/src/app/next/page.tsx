"use client";

import NotFound from "@/app/not-found";
import { CareerPage } from "@/features/premium/pages/CareerPage";

export default function NextPage() {
  return <CareerPage notFound={<NotFound />} />;
}
