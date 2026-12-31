import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { ShieldAlert, CheckCircle, MailOpen, ArrowRight, UserCheck } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Card, CardTitle, CardDescription, CardContent } from "@/shared/ui/card";
import { LoadingButton } from "@/shared/ui/loading-button";
import { Skeleton } from "@/shared/ui/skeleton";
import { Stack } from "@/shared/layout";
import { ROUTES } from "@/shared/constants/routes";
import { appendSafeReturnTo, useAuthState } from "@/features/auth";
import { useAccountAction } from "@/features/auth/hooks/useSignupPrompt";
import { rememberPendingAction } from "@/features/auth/store/signupPrompt.store";
import { getInvitationByToken, acceptInvitationByToken, type ClubInvitationPublic } from "@/features/club-panel/api/members.api";
import confetti from "canvas-confetti";
import { useTranslation } from "react-i18next";

export function InviteLandingPage() {
  const params = useParams<{ token?: string | string[] }>();
  const token = Array.isArray(params.token) ? params.token[0] : params.token;
  const router = useRouter();
  const { isAuthenticated, userEmail } = useAuthState();
  const { t } = useTranslation();


  const [loading, setLoading] = useState(true);
  const [accepting, setAccepting] = useState(false);
  const [inviteInfo, setInviteInfo] = useState<ClubInvitationPublic | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    if (!token) {
      setError("No invitation token provided.");
      setLoading(false);
      return;
    }

    async function loadInvite() {
      try {
        const data = await getInvitationByToken(token!);
        setInviteInfo(data);
      } catch (err) {
        console.error("Failed to load invitation:", err);
        setError("This invitation is invalid, has expired, or was already accepted.");
      } finally {
        setLoading(false);
      }
    }

    void loadInvite();
  }, [token]);

  const handleAccept = async () => {
    if (!token || accepting) return;
    setAccepting(true);
    setError(null);

    try {
      await acceptInvitationByToken(token);
      setSuccess(true);

      confetti({
        particleCount: 150,
        spread: 80,
        origin: { y: 0.6 }
      });

      setTimeout(() => {
        router.push(ROUTES.CLUB_PANEL);
      }, 2000);
    } catch (err) {
      console.error("Failed to accept invitation:", err);
      setError("Failed to accept invitation. Please try again.");
      setAccepting(false);
    }
  };

  const invitedHere = Boolean(
    userEmail && inviteInfo && userEmail.toLowerCase() === inviteInfo.email.toLowerCase(),
  );
  // Signing up or in from here comes back here and joins the team, once signed in as the invited
  // address (another account sees the mismatch warning and decides).
  useAccountAction(
    { kind: "acceptInvite", token: token ?? "" },
    { ready: Boolean(inviteInfo), isDone: () => success || !invitedHere, resume: () => void handleAccept() },
  );

  const handleAuthRedirect = (mode: "signup" | "login") => {
    if (!inviteInfo || !token) return;
    rememberPendingAction({ kind: "acceptInvite", token });
    const searchParams = new URLSearchParams({
      token,
      email: inviteInfo.email,
      mode: mode,
    });
    router.push(appendSafeReturnTo(`${ROUTES.LOGIN}?${searchParams.toString()}`, `${ROUTES.INVITE}/${token}`));
  };

  return (
    <div className="min-h-[80vh] flex items-center justify-center px-4 py-12 relative overflow-hidden">
      <div className="absolute top-1/4 left-1/4 size-72 rounded-full bg-primary/10 blur-3xl pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 size-96 rounded-full bg-blue-500/10 blur-3xl pointer-events-none" />

      <Card className="max-w-md w-full border border-border/80 bg-surface/60 backdrop-blur-md shadow-2xl relative z-10 overflow-hidden">
        <div className="h-1.5 w-full bg-gradient-to-r from-primary via-blue-500 to-indigo-600" />

        <CardContent className="pt-8 px-6 pb-6 text-center space-y-6">
          {error ? (
            <div className="space-y-4 animate-in fade-in zoom-in duration-200">
              <div className="size-16 rounded-full bg-destructive/10 border border-destructive/20 flex items-center justify-center mx-auto text-destructive">
                <ShieldAlert className="size-8" />
              </div>
              <CardTitle className="text-xl font-bold tracking-tight text-foreground">{t("inviteLanding.errorTitle")}</CardTitle>
              <CardDescription className="text-sm text-muted-foreground">
                {error}
              </CardDescription>
              <Button onMouseDown={() => router.push(ROUTES.EVENTS)} className="w-full mt-2">
                {t("inviteLanding.goHome")}
              </Button>
            </div>
          ) : success ? (
            <div className="space-y-4 animate-in fade-in zoom-in duration-200">
              <div className="size-16 rounded-full bg-success/10 border border-success/20 flex items-center justify-center mx-auto text-success">
                <CheckCircle className="size-8" />
              </div>
              <CardTitle className="text-2xl font-bold tracking-tight text-foreground">{t("inviteLanding.successTitle")}</CardTitle>
              <p className="text-muted-foreground text-sm">
                {t("inviteLanding.successMessagePrefix")} <strong>{inviteInfo?.club_name}</strong>.
              </p>
              <p className="text-xs text-primary animate-pulse font-medium pt-2">
                {t("inviteLanding.redirecting")}
              </p>
            </div>
          ) : (
            <div className="space-y-5 animate-in fade-in zoom-in duration-200" aria-busy={loading} aria-label={loading ? t("inviteLanding.validating") : undefined}>
              <div className="size-16 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center mx-auto text-primary">
                <MailOpen className="size-8" />
              </div>

              <div className="space-y-2">
                {loading ? (
                  <Skeleton className="mx-auto h-8 w-3/4" />
                ) : (
                  <CardTitle className="text-2xl font-bold tracking-tight text-foreground">
                    {t("inviteLanding.manageTitle", { clubName: inviteInfo?.club_name })}
                  </CardTitle>
                )}
                <CardDescription className="text-sm">
                  {t("inviteLanding.description")}
                </CardDescription>
              </div>

              <div className="p-3 bg-secondary/40 border border-border rounded-xl">
                <p className="text-xs text-muted-foreground font-medium mb-1">{t("inviteLanding.emailBadgeLabel")}</p>
                {loading ? <Skeleton className="mx-auto h-5 w-2/3" /> : (
                  <p className="text-sm font-semibold text-foreground break-all">{inviteInfo?.email}</p>
                )}
              </div>

              {isAuthenticated && userEmail && inviteInfo && userEmail.toLowerCase() !== inviteInfo.email.toLowerCase() && (
                <div className="p-3 bg-warning/10 border border-warning/20 rounded-xl text-start flex gap-3 text-warning">
                  <ShieldAlert className="size-5 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-xs font-semibold">{t("inviteLanding.mismatchTitle")}</p>
                    <p className="text-[11px] leading-relaxed opacity-90">
                      {t("inviteLanding.mismatchMessage", { invitedEmail: inviteInfo.email, currentEmail: userEmail })}
                    </p>
                  </div>
                </div>
              )}

              <Stack gap={3}>
                {isAuthenticated ? (
                  <LoadingButton
                    onMouseDown={handleAccept}
                    size="lg"
                    disabled={loading}
                    isLoading={accepting}
                    loadingText={t("inviteLanding.joining")}
                  >
                    <UserCheck />
                    {t("inviteLanding.acceptButton")}
                  </LoadingButton>
                ) : (
                  <div className="space-y-3">
                    <Button disabled={loading} onMouseDown={() => handleAuthRedirect("signup")} className="w-full h-11 text-sm font-medium group">
                      {t("inviteLanding.signUpButton")}
                      <ArrowRight className="size-4 ms-2 transition-transform group-hover:translate-x-1 rtl:group-hover:-translate-x-1" />
                    </Button>
                    <div className="text-xs text-muted-foreground text-center">
                      {t("inviteLanding.alreadyHaveAccount")}{" "}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={loading}
                        onMouseDown={() => handleAuthRedirect("login")}
                      >
                        {t("inviteLanding.logIn")}
                      </Button>
                    </div>
                  </div>
                )}
              </Stack>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
