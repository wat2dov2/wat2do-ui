import { toast } from "@/shared/hooks/use-toast";

/** A short note at the top of the screen: in its usual corner it would cover the chat's text box. */
export const chatToast = (description: string, variant?: "destructive") => toast({ description, variant, position: "top-center" });
