"use client";

import NotFound from "@/app/not-found";
import { CareerDataPage } from "@/features/premium/pages/CareerDataPage";

export default function NextDataPage() {
  return <CareerDataPage notFound={<NotFound />} />;
}
