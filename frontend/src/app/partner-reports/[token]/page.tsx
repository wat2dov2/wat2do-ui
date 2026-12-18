import { CampusPartnerReportPage } from "@/features/clubs/pages/CampusPartnerReportPage";

interface PartnerReportPageProps {
  params: Promise<{ token: string }>;
}

/** A campus partner's monthly report, open to whoever holds its link. */
export default async function PartnerReportPage({ params }: PartnerReportPageProps) {
  const { token } = await params;
  return <CampusPartnerReportPage token={token} />;
}
