import { CampusPartnerPage } from "@/features/clubs/pages/CampusPartnerPage";
import { getRequestSchool } from "@/shared/api/schools.server";

interface PartnerPageProps {
  params: Promise<{ slug: string }>;
}

/** A campus partner's co-branded page, on the site of the school it serves. */
export default async function PartnerPage({ params }: PartnerPageProps) {
  const [{ slug }, school] = await Promise.all([params, getRequestSchool()]);
  return <CampusPartnerPage school={school} slug={slug} />;
}
