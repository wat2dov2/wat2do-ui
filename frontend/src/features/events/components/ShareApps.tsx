import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Ellipsis, Mail } from "lucide-react";
import type { ShareApp } from "@/features/events/lib/shareApps";
import { createAdaptivePressHandlers } from "@/shared/hooks/useMouseDownPress";
import { cn } from "@/shared/lib/utils";
import {
  DiscordIcon,
  FacebookIcon,
  LineIcon,
  LinkedInIcon,
  MessagesIcon,
  WeChatIcon,
  WhatsAppIcon,
  XIcon,
} from "@/shared/ui/platform-icons";

type Icon = ComponentType<{ className?: string }>;

const APPS: Record<ShareApp, { Icon: Icon; colours: string }> = {
  messages: { Icon: MessagesIcon, colours: "bg-[#34C759] text-white" },
  whatsapp: { Icon: WhatsAppIcon, colours: "bg-[#25D366] text-white" },
  discord: { Icon: DiscordIcon, colours: "bg-[#5865F2] text-white" },
  x: { Icon: XIcon, colours: "bg-black text-white dark:bg-white dark:text-black" },
  linkedin: { Icon: LinkedInIcon, colours: "bg-[#0A66C2] text-white" },
  facebook: { Icon: FacebookIcon, colours: "bg-[#1877F2] text-white" },
  email: { Icon: Mail, colours: "bg-zinc-600 text-white" },
  wechat: { Icon: WeChatIcon, colours: "bg-[#07C160] text-white" },
  line: { Icon: LineIcon, colours: "bg-[#06C755] text-white" },
};

const SIZES = { sm: "size-11.5", lg: "size-13.5" } as const;

interface ShareAppsProps {
  apps: ShareApp[];
  onShare: (app: ShareApp) => void;
  /** Ends the row with "More", for the apps it has no room for. */
  onMore?: () => void;
  size: keyof typeof SIZES;
}

function AppButton({ label, name, Icon, colours, size, onPress }: {
  label: string;
  /** Read aloud instead of the label. */
  name?: string;
  Icon: Icon;
  colours: string;
  size: keyof typeof SIZES;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      {...createAdaptivePressHandlers({ onClick: onPress })}
      className="group flex min-w-0 cursor-pointer flex-col items-center gap-[7px] outline-none"
      aria-label={name}
    >
      <span
        className={cn(
          "flex items-center justify-center rounded-full transition-[scale,filter] duration-150 group-hover:brightness-92 group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-ring group-active:scale-[0.94]",
          SIZES[size],
          colours,
        )}
      >
        <Icon className="size-6" />
      </span>
      <span className="max-w-full truncate text-[12.5px] leading-tight text-foreground">{label}</span>
    </button>
  );
}

/** Rows of round app icons, each opening its app on the ready message. */
export function ShareApps({ apps, onShare, onMore, size }: ShareAppsProps) {
  const { t } = useTranslation();
  return (
    <div className={cn("grid shrink-0", size === "lg" ? "grid-cols-5" : "grid-cols-4 gap-y-3.5")}>
      {apps.map((app) => {
        const label = t(`events.shareDialog.channels.${app}`);
        return (
          <AppButton
            key={app}
            label={label}
            name={t("events.shareDialog.shareOn", { channel: label })}
            {...APPS[app]}
            size={size}
            onPress={() => onShare(app)}
          />
        );
      })}
      {onMore ? (
        <AppButton label={t("events.shareDialog.more")} Icon={Ellipsis} colours="bg-secondary text-foreground" size={size} onPress={onMore} />
      ) : null}
    </div>
  );
}
