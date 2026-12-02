import type { Metadata } from "next";
import imgAuthLogo from "@/assets/38e8096a28295e8dcc0e5020d0a5f3dd85d5f019.png";
import { AuthEntryPage } from "@/features/auth/pages/AuthEntryPage";
import { QP } from "@/shared/constants/queryParams";
import { buildNoIndexPageMetadata } from "@/shared/lib/seo";

export const revalidate = 0;

interface LoginPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function firstSearchParam(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export const metadata: Metadata = buildNoIndexPageMetadata({
  title: "Sign In to Wat2Do",
  description:
    "Sign in or create a Wat2Do account to save campus events, follow student clubs, and personalize your event feed.",
  image: {
    url: imgAuthLogo.src,
    alt: "Wat2Do campus event discovery",
    width: imgAuthLogo.width,
    height: imgAuthLogo.height,
    type: "image/png",
  },
});

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const query = await searchParams;

  return (
    <AuthEntryPage
      initialEmail={firstSearchParam(query.email)}
      invitationToken={firstSearchParam(query.token)}
      initialReturnTo={firstSearchParam(query[QP.RETURN_TO])}
      initialOAuthError={firstSearchParam(query[QP.OAUTH_ERROR])}
    />
  );
}
