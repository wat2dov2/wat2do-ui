import { Phone } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Unbroken } from "@/features/contact/components/Unbroken";
import { helpLines } from "@/features/contact/lib/help";
import type { SiteMessageCards } from "@/features/contact/lib/siteMessage";
import { Button } from "@/shared/ui/button";
import { Item, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemTitle } from "@/shared/ui/item";

/**
 * Who can help somebody in danger, with a button for each way to reach them and
 * the number in words beside it, as a laptop cannot call. One the chat has shown
 * already (`repeated`) is only its first line.
 */
export function HelpCard({ cards, repeated }: { cards: SiteMessageCards; repeated: boolean }) {
  const { t } = useTranslation();
  const lines = helpLines(cards, t);
  if (lines.length === 0) return null;

  return (
    <ItemGroup role="group" aria-label={t("siteMessage.help.title")}>
      {repeated ? null : (
        <p className="flex items-center gap-2 bg-muted px-3 py-2 font-medium">
          <Phone aria-hidden="true" className="size-4 shrink-0" />
          {t("siteMessage.help.title")}
        </p>
      )}
      {(repeated ? lines.slice(0, 1) : lines).map(({ title, line, actions, isMain }) => (
        <Item key={title} size="xs" className="p-3">
          <ItemContent>
            <ItemTitle><span dir="auto"><Unbroken text={title} /></span></ItemTitle>
            <ItemDescription length="lines"><span dir="auto">{line}</span></ItemDescription>
          </ItemContent>
          {/* Side by side, or one over the other in a language whose words are longer. */}
          <ItemFooter className="flex flex-wrap gap-2 *:w-auto *:flex-1">
            {actions.map(({ label, name, href }) => (
              <Button key={href} asChild size="sm" variant={isMain ? "primary" : "outline"}>
                <a href={href} aria-label={name}>{label}</a>
              </Button>
            ))}
          </ItemFooter>
        </Item>
      ))}
    </ItemGroup>
  );
}
