"use client";

import { useState } from "react";
import { DialogBody, Section, Stack } from "@/shared/layout";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardDescription, CardHeader } from "@/shared/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { ChevronDown } from "lucide-react";
import {
  TapTooltip,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";
import { ShowcaseBlock } from "./ShowcaseBlock";

export function OverlaysSection() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [cardDialogOpen, setCardDialogOpen] = useState(false);
  const [splitDialogOpen, setSplitDialogOpen] = useState(false);

  return (
    <TooltipProvider>
      <Section
        id="overlays"
        title="Overlays"
        description="Dialogs, tooltips, and dropdown menus."
        variant="surface"
      >
        <Stack gap={6}>
          <ShowcaseBlock label="Dialog">
            <Button variant="outline" onClick={() => setDialogOpen(true)}>
              Open dialog
            </Button>
            <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
              <DialogContent size="md">
                <DialogHeader>
                  <DialogTitle>Confirm action</DialogTitle>
                  <DialogDescription>
                    Dialogs use rounded-xl surfaces with semantic background and
                    border tokens.
                  </DialogDescription>
                </DialogHeader>
                <DialogBody>
                  <p className="text-sm text-muted-foreground">
                    DialogBody owns scrolling when content exceeds the canonical
                    overlay height.
                  </p>
                </DialogBody>
                <DialogFooter>
                  <Button variant="ghost" onClick={() => setDialogOpen(false)}>
                    Cancel
                  </Button>
                  <Button onClick={() => setDialogOpen(false)}>Confirm</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </ShowcaseBlock>

          <ShowcaseBlock label="Dialog (card)">
            <Button variant="outline" onClick={() => setCardDialogOpen(true)}>
              Open card dialog
            </Button>
            <Dialog open={cardDialogOpen} onOpenChange={setCardDialogOpen}>
              <DialogContent variant="card" size="md" aria-describedby={undefined}>
                <Card>
                  <CardHeader>
                    <DialogTitle>A card of its own</DialogTitle>
                    <CardDescription>
                      The card draws the surface and the dialog only places it,
                      the way the sign-in dialog shows the login page&apos;s card.
                    </CardDescription>
                  </CardHeader>
                </Card>
              </DialogContent>
            </Dialog>
          </ShowcaseBlock>

          <ShowcaseBlock label="Dialog (split)">
            <Button variant="outline" onClick={() => setSplitDialogOpen(true)}>
              Open split dialog
            </Button>
            <Dialog open={splitDialogOpen} onOpenChange={setSplitDialogOpen}>
              <DialogContent variant="split">
                <div className="bg-secondary" />
                <Stack gap={1} className="p-9">
                  <DialogTitle size="lg">Two halves</DialogTitle>
                  <DialogDescription>
                    A picture on its stage, and beside it what to do with it, the
                    way the share window shows an event&apos;s story.
                  </DialogDescription>
                </Stack>
              </DialogContent>
            </Dialog>
          </ShowcaseBlock>

          <ShowcaseBlock label="Tooltip">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost">Hover for tooltip</Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>Campus events update daily</p>
              </TooltipContent>
            </Tooltip>
          </ShowcaseBlock>

          <ShowcaseBlock label="TapTooltip">
            <TapTooltip content="Registration required">
              <Badge asChild variant="outline" size="lg">
                <button type="button">Tap, click or hover</button>
              </Badge>
            </TapTooltip>
          </ShowcaseBlock>

          <ShowcaseBlock label="DropdownMenu">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  Open menu
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem>View profile</DropdownMenuItem>
                <DropdownMenuItem>Settings</DropdownMenuItem>
                <DropdownMenuItem variant="destructive">Sign out</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </ShowcaseBlock>
        </Stack>
      </Section>
    </TooltipProvider>
  );
}
