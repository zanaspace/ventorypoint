"use client";

import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { HelpCircle, Sparkles, CheckCircle2, ArrowRight, BookOpen } from "lucide-react";
import { useDropdownPosition } from "@/components/ui/use-dropdown-position";

/**
 * Hover/tap guide tooltips for Sprint 8 (Orders, Holds & Allocation).
 * Same pattern as InboundHelpTooltip / InventoryHelpTooltip.
 */

export type OrderGuideKey =
  | "new_order"
  | "order_status"
  | "order_client"
  | "order_facility"
  | "order_number"
  | "requested_ship_date"
  | "add_line_sku"
  | "add_line_qty"
  | "validate_order"
  | "hold_type"
  | "hold_reason"
  | "allocate_order"
  | "rotation_rule"
  | "release_allocation";

export interface OrderGuideContent {
  title: string;
  badge: string;
  simpleMeaning: string;
  everydayAnalogy: string;
  exampleScenario: {
    heading: string;
    flow: string[];
    outcome: string;
  };
  howToSteps: string[];
}

export const ORDER_GUIDES: Record<OrderGuideKey, OrderGuideContent> = {
  new_order: {
    title: "New Order",
    badge: "Action • Reserve Stock for a Client",
    simpleMeaning: "Creates a draft order that you'll add line items to, validate, and then allocate against available inventory.",
    everydayAnalogy: "Like starting a shopping cart before you check out — nothing is reserved yet until you confirm it.",
    exampleScenario: {
      heading: "Example: New Client Order",
      flow: ["Create order (draft)", "Add lines", "Validate", "Allocate"],
      outcome: "Once allocated, the exact lots or serials this order will ship from are reserved and can't be taken by another order.",
    },
    howToSteps: [
      "Click 'New Order'.",
      "Choose the client and facility the order belongs to.",
      "Enter an order number and (optionally) a requested ship date.",
      "Save, then add line items from the order detail page.",
    ],
  },
  order_status: {
    title: "Order Status",
    badge: "Field • Order Lifecycle",
    simpleMeaning: "Shows where this order is in its lifecycle, from being drafted to fully allocated or fulfilled.",
    everydayAnalogy: "Like an order tracking page: 'Processing' → 'Packed' → 'Shipped'.",
    exampleScenario: {
      heading: "Example: Status Flow",
      flow: ["draft", "validated", "allocated", "fulfilled"],
      outcome: "A 'held' order can't be allocated until the hold blocking it is released, no matter what status it was in before.",
    },
    howToSteps: [
      "draft: still being built — lines can be added or changed.",
      "validated: lines checked and ready to allocate.",
      "held: blocked by a credit, fraud, inventory, manual, or compliance hold.",
      "allocated / partially_allocated: stock reserved, in full or in part.",
      "cancelled / fulfilled: terminal states.",
    ],
  },
  order_client: {
    title: "Client",
    badge: "Field • Who the Order Is For",
    simpleMeaning: "The brand/client account this order belongs to — every line must use a SKU from this client's catalog.",
    everydayAnalogy: "Like addressing an order to a specific tenant in a shared warehouse building.",
    exampleScenario: {
      heading: "Example: Multi-Client Warehouse",
      flow: ["Pick client", "Lines restricted to their SKUs", "Allocation only touches their stock"],
      outcome: "Because you run a 3PL, this keeps Client A's order from ever drawing on Client B's inventory.",
    },
    howToSteps: ["Open the client dropdown.", "Search or scroll to find the brand this order is for.", "Select it before adding any lines."],
  },
  order_facility: {
    title: "Facility",
    badge: "Field • Fulfilling Warehouse",
    simpleMeaning: "Which physical warehouse this order will be allocated and shipped from.",
    everydayAnalogy: "Like choosing which store branch will pack and ship your order.",
    exampleScenario: {
      heading: "Example: Multi-Facility Ops",
      flow: ["Pick facility", "Allocation only searches that facility's stock"],
      outcome: "If the stock you need is sitting in a different facility, allocation will come back short instead of pulling from elsewhere.",
    },
    howToSteps: ["Open the facility dropdown.", "Select the warehouse that will fulfill this order."],
  },
  order_number: {
    title: "Order Number",
    badge: "Field • Unique Reference",
    simpleMeaning: "A reference number for this order, unique within your organization, so you can match it to a client's PO or sales order.",
    everydayAnalogy: "Like the order number printed on a receipt.",
    exampleScenario: {
      heading: "Example",
      flow: ["Client sends SO#4821", "Enter SO#4821 here"],
      outcome: "If you reuse a number already in use, the system will reject it and ask for a unique one.",
    },
    howToSteps: ["Copy the order/PO number from the client's paperwork or system.", "Paste it in exactly, for easy matching later."],
  },
  requested_ship_date: {
    title: "Requested Ship Date",
    badge: "Field • Optional",
    simpleMeaning: "The date the client wants this order to ship by. Used to skip lots that would expire too soon before that date.",
    everydayAnalogy: "Like telling the kitchen 'this needs to go out by Friday' so they don't use ingredients that'll spoil before then.",
    exampleScenario: {
      heading: "Example: Shelf-Life Protection",
      flow: ["Ship date: Dec 20", "SKU needs 10 days min shelf life", "Lots expiring before Dec 30 are skipped"],
      outcome: "This prevents allocating stock that would already be too close to expiry by the time it reaches the client.",
    },
    howToSteps: ["Pick the date the client expects this order to ship.", "Leave blank if there's no firm date yet — allocation will just ignore shelf-life minimums."],
  },
  add_line_sku: {
    title: "SKU",
    badge: "Field • Item Identifier",
    simpleMeaning: "The catalog item this line is ordering, restricted to the order's client and active SKUs only.",
    everydayAnalogy: "Like picking an item from a client-specific catalog page.",
    exampleScenario: {
      heading: "Example",
      flow: ["Search 'IND-70G'", "Resolves to 'Indomie Noodles 70g'"],
      outcome: "Only this client's active SKUs show up, so you can't accidentally add another client's product.",
    },
    howToSteps: ["Open the SKU dropdown.", "Search by code or name.", "Confirm the resolved product looks right before adding the line."],
  },
  add_line_qty: {
    title: "Quantity",
    badge: "Field • Requested Quantity",
    simpleMeaning: "How many units (in the chosen UoM) the client is ordering for this line.",
    everydayAnalogy: "Like the quantity printed on a sales order line.",
    exampleScenario: {
      heading: "Example",
      flow: ["Enter 10 cases", "Stored internally as eaches"],
      outcome: "Adding the same SKU again accumulates onto the existing line instead of creating a duplicate row.",
    },
    howToSteps: ["Enter the number of units requested.", "Make sure the UoM selector matches how the client ordered it (each / inner / case / pallet)."],
  },
  validate_order: {
    title: "Validate Order",
    badge: "Action • Pre-Allocation Check",
    simpleMeaning: "Checks every line for problems (inactive SKU, wrong client, bad quantity) before the order can be allocated.",
    everydayAnalogy: "Like a final review of a shopping cart before checkout, flagging anything out of stock or discontinued.",
    exampleScenario: {
      heading: "Example: Catching a Problem Early",
      flow: ["Click Validate", "One SKU is inactive", "Error list shown, order stays draft"],
      outcome: "Every problem is listed at once, so you can fix them all before trying again, instead of one error at a time.",
    },
    howToSteps: ["Add all the lines you need first.", "Click 'Validate Order'.", "Fix any listed errors, then validate again — once clean, the order moves to 'validated'."],
  },
  hold_type: {
    title: "Hold Type",
    badge: "Field • Why the Order Is Blocked",
    simpleMeaning: "The category of reason this order is being held back from allocation — credit, fraud, inventory, manual, or compliance.",
    everydayAnalogy: "Like the reason code a bank gives for freezing a transaction.",
    exampleScenario: {
      heading: "Example",
      flow: ["Finance flags unpaid invoice", "Place 'credit' hold", "Order can't be allocated until released"],
      outcome: "Anyone reviewing this order later can immediately see why it was blocked, not just that it was.",
    },
    howToSteps: ["Pick the type that best matches why you're blocking this order.", "Add a specific reason next."],
  },
  hold_reason: {
    title: "Hold Reason",
    badge: "Field • Required",
    simpleMeaning: "A short explanation of why this specific hold was placed, shown in the order's hold history.",
    everydayAnalogy: "Like the note a manager writes on a blocked transaction.",
    exampleScenario: {
      heading: "Example",
      flow: ["Hold type: credit", "Reason: 'Invoice #552 unpaid 45 days'"],
      outcome: "Whoever releases this hold later can see exactly what needs to be resolved first.",
    },
    howToSteps: ["Write a short, specific reason.", "Mention any reference (invoice #, ticket #) that'll help whoever resolves it."],
  },
  allocate_order: {
    title: "Allocate",
    badge: "Action • Reserve Stock",
    simpleMeaning:
      "Reserves specific inventory (lots, serials, or loose stock) against this order's lines, using each SKU's configured rotation rule (FIFO/FEFO/LIFO).",
    everydayAnalogy: "Like a warehouse picker walking the floor and physically setting aside the exact items for this order before it ships.",
    exampleScenario: {
      heading: "Example: FEFO Allocation",
      flow: ["SKU is FEFO-tracked", "Nearest-expiry lot picked first", "Allocated to this order's line"],
      outcome:
        "If there isn't enough stock to fully cover a line, it's marked 'short' and the order becomes 'partially_allocated' instead of over-promising.",
    },
    howToSteps: [
      "Validate the order first.",
      "Make sure there's no active hold.",
      "Click 'Allocate' — the system reserves stock line by line and shows what was drawn from below each line.",
    ],
  },
  rotation_rule: {
    title: "Line Status & Rotation",
    badge: "Field • Allocation Outcome",
    simpleMeaning: "Shows whether this line is still open, fully allocated, or short (couldn't get enough stock) after the last allocation attempt.",
    everydayAnalogy: "Like a packing slip showing 'fulfilled' vs 'backordered' per item.",
    exampleScenario: {
      heading: "Example: Rotation Rules",
      flow: ["FIFO: oldest lot first", "FEFO: nearest-expiry lot first", "LIFO: newest lot first"],
      outcome: "Each SKU's catalog setting decides which lot allocation reaches for first — this isn't configurable per order.",
    },
    howToSteps: ["open: no stock reserved yet.", "allocated: fully reserved.", "short: partially reserved — more stock is needed to complete it."],
  },
  release_allocation: {
    title: "Release",
    badge: "Action • Undo an Allocation",
    simpleMeaning: "Returns a line's reserved stock back to available inventory, for example if the order is being changed or cancelled.",
    everydayAnalogy: "Like a store clerk putting picked items back on the shelf because the customer changed their order.",
    exampleScenario: {
      heading: "Example",
      flow: ["Line allocated 5 units", "Click Release", "5 units become available again"],
      outcome: "The line goes back to 'open' and the order's status is recalculated from its remaining lines.",
    },
    howToSteps: ["Click 'Release' next to an allocated line.", "Optionally note why.", "Confirm — the exact lots/serials drawn for that line are returned to available stock."],
  },
};

interface OrderHelpTooltipProps {
  guideKey: OrderGuideKey;
  /** "light" = white-on-dark trigger icon for colored/dark buttons. */
  variant?: "default" | "light";
}

export function OrderHelpTooltip({ guideKey, variant = "default" }: OrderHelpTooltipProps) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const closeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const guide = ORDER_GUIDES[guideKey];

  const { style } = useDropdownPosition(triggerRef, isOpen, {
    align: "start",
    width: 360,
    minSpaceBelow: 380,
  });

  const clearCloseTimer = () => {
    if (closeTimeoutRef.current) {
      clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }
  };

  const handleMouseEnter = () => {
    clearCloseTimer();
    setIsOpen(true);
  };

  const handleMouseLeave = () => {
    clearCloseTimer();
    closeTimeoutRef.current = setTimeout(() => {
      setIsOpen(false);
    }, 140);
  };

  useEffect(() => {
    return () => clearCloseTimer();
  }, []);

  if (!guide) return null;

  return (
    <>
      <span
        ref={triggerRef}
        role="button"
        tabIndex={0}
        aria-label={`What is ${guide.title}?`}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onFocus={handleMouseEnter}
        onBlur={handleMouseLeave}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsOpen((prev) => !prev);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            setIsOpen((prev) => !prev);
          }
        }}
        className={`inline-flex items-center justify-center rounded-full p-0.5 transition-all cursor-help select-none align-middle ${
          variant === "light"
            ? "text-white/80 hover:text-white hover:bg-white/20"
            : isOpen
              ? "text-primary bg-primary/15 scale-110"
              : "text-muted-foreground/75 hover:text-primary hover:bg-primary/10"
        }`}
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </span>

      {isOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            style={{
              ...style,
              width: "min(360px, calc(100vw - 16px))",
            }}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
            onClick={(e) => e.stopPropagation()}
            className="z-[9999] flex flex-col rounded-2xl border border-border bg-surface text-foreground shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
          >
            {/* Top Header Banner */}
            <div className="shrink-0 px-4 py-3 bg-accent/50 border-b border-border flex items-start justify-between gap-2">
              <div>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-primary/15 text-primary border border-primary/25">
                  <BookOpen className="w-2.5 h-2.5" />
                  {guide.badge}
                </span>
                <h4 className="text-sm font-bold text-foreground mt-1">{guide.title}</h4>
              </div>
            </div>

            {/* Body Content */}
            <div className="min-h-0 overflow-y-auto p-4 space-y-3.5 text-left whitespace-normal">
              {/* Simple Plain-English Meaning */}
              <div>
                <p className="text-xs leading-relaxed text-foreground font-medium">{guide.simpleMeaning}</p>
                <p className="text-[11px] leading-relaxed text-muted-foreground mt-1.5 italic bg-muted/50 p-2.5 rounded-lg border border-border/60">
                  💡 {guide.everydayAnalogy}
                </p>
              </div>

              {/* Visual Mini-Example Box */}
              <div className="rounded-xl bg-background border border-border p-3 space-y-2">
                <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                  <Sparkles className="w-3 h-3" />
                  <span>{guide.exampleScenario.heading}</span>
                </div>

                {/* Visual Flow Pills */}
                <div className="flex flex-wrap items-center gap-1.5 py-1">
                  {guide.exampleScenario.flow.map((stepText, idx) => (
                    <div key={idx} className="flex items-center gap-1">
                      <span className="px-2 py-1 rounded-md bg-accent/60 border border-border text-[11px] font-mono font-semibold text-foreground">
                        {stepText}
                      </span>
                      {idx < guide.exampleScenario.flow.length - 1 && (
                        <ArrowRight className="w-3 h-3 text-muted-foreground shrink-0" />
                      )}
                    </div>
                  ))}
                </div>

                <p className="text-[11px] text-muted-foreground leading-snug whitespace-pre-line">
                  {guide.exampleScenario.outcome}
                </p>
              </div>

              {/* How to Do It (Numbered Steps) */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                  <span>How to do it</span>
                </div>
                <ol className="space-y-1.5">
                  {guide.howToSteps.map((step, index) => (
                    <li key={index} className="flex items-start gap-2 text-[11px] text-foreground/90 leading-snug">
                      <span className="w-4 h-4 rounded-full bg-primary/15 text-primary font-bold text-[10px] flex items-center justify-center shrink-0 mt-0.5">
                        {index + 1}
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
