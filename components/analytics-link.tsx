"use client";

import Link from "next/link";
import type { ComponentProps, MouseEventHandler } from "react";
import { trackEvents, type AnalyticsEventSpec } from "@/lib/analytics";

type AnalyticsLinkProps = Omit<ComponentProps<typeof Link>, "onClick"> & {
  analyticsEvents: AnalyticsEventSpec | AnalyticsEventSpec[];
  onClick?: MouseEventHandler<HTMLAnchorElement>;
};

type AnalyticsAnchorProps = ComponentProps<"a"> & {
  analyticsEvents: AnalyticsEventSpec | AnalyticsEventSpec[];
};

// WhatsApp events are handled once at the document level, including plain support links.
function linkTracking(events: AnalyticsEventSpec | AnalyticsEventSpec[], onClick?: MouseEventHandler<HTMLAnchorElement>) {
  const list = Array.isArray(events) ? events : [events];
  const whatsapp = list.find(event => event.name === "whatsapp_click");
  if (whatsapp) {
    const position = whatsapp.params?.button_position;
    const item = whatsapp.params?.item_id;
    return {
      "data-whatsapp-position": typeof position === "string" ? position : undefined,
      "data-whatsapp-item": typeof item === "string" ? item : undefined,
      onClick
    };
  }
  const handleClick: MouseEventHandler<HTMLAnchorElement> = (event) => {
    trackEvents(events);
    onClick?.(event);
  };
  return { onClick: handleClick };
}

export function AnalyticsLink({
  analyticsEvents,
  onClick,
  ...props
}: AnalyticsLinkProps) {
  return <Link {...props} {...linkTracking(analyticsEvents, onClick)} />;
}

export function AnalyticsAnchor({
  analyticsEvents,
  onClick,
  ...props
}: AnalyticsAnchorProps) {
  return <a {...props} {...linkTracking(analyticsEvents, onClick)} />;
}