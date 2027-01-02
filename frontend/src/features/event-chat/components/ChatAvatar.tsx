import { AvatarStack } from "@/shared/ui/avatar-stack";
import { nameInitial } from "@/shared/utils/string";

/** Somebody's picture beside what they said, or the first letter of their name. Its ring is the panel it stands on. */
export function ChatAvatar({ name, photoUrl }: { name: string; photoUrl: string | null }) {
  return (
    <div className="[--background:var(--surface-elevated)]">
      <AvatarStack
        decorative
        avatars={[{ src: photoUrl, name }]}
        fallback={<span className="flex size-full items-center justify-center bg-secondary text-[13px] font-semibold dark:bg-muted">{nameInitial(name)}</span>}
      />
    </div>
  );
}
