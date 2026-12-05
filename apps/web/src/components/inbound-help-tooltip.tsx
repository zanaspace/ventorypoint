"use client";

import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { HelpCircle, Sparkles, CheckCircle2, ArrowRight, BookOpen } from "lucide-react";
import { useDropdownPosition } from "@/components/ui/use-dropdown-position";

/**
 * Hover/tap guide tooltips for Sprint 7 (Inbound Receiving & Putaway).
 * Same pattern as CatalogHelpTooltip / InventoryHelpTooltip, shared here
 * because this module spans three route trees (dashboard/inbound,
 * floor/receive, floor/putaway) instead of one.
 */

export type InboundGuideKey =
  | "new_asn"
  | "asn_status"
  | "asn_client"
  | "asn_facility"
  | "asn_reference"
  | "asn_carrier"
  | "asn_expected_arrival"
  | "check_in_asn"
  | "import_lines_csv"
  | "add_line_sku"
  | "add_line_qty"
  | "add_line_uom"
  | "receipts_panel"
  | "close_receipt"
  | "approve_exception"
  | "start_unplanned_receipt"
  | "receive_quantity"
  | "receive_lot"
  | "receive_expiry"
  | "receive_container"
  | "receive_serial"
  | "putaway_suggestion"
  | "putaway_scan_different";

export interface InboundGuideContent {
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

export const INBOUND_GUIDES: Record<InboundGuideKey, InboundGuideContent> = {
  new_asn: {
    title: "New ASN (Advance Shipment Notice)",
    badge: "Action • Pre-Advise Inbound Stock",
    simpleMeaning:
      "Creates a record of a shipment you're expecting before it physically arrives, so the dock knows what to look for.",
    everydayAnalogy:
      "Like telling the front desk 'a delivery is coming for apartment 4B' before the courier shows up.",
    exampleScenario: {
      heading: "Example: Expecting a Supplier Truck",
      flow: ["Create ASN", "Add expected lines", "Check in at dock"],
      outcome:
        "Floor workers can then pick this ASN from the /floor/receive screen and scan against the exact quantities you expected.",
    },
    howToSteps: [
      "Click 'New ASN'.",
      "Choose the client and facility the shipment belongs to.",
      "Enter the carrier's reference number, carrier name, and expected arrival date.",
      "Save, then add line items (the SKUs and quantities you're expecting).",
    ],
  },
  asn_status: {
    title: "ASN Status",
    badge: "Field • Shipment Lifecycle",
    simpleMeaning: "Shows where this shipment is in its lifecycle, from being planned to fully received.",
    everydayAnalogy: "Like a parcel tracking status: 'Order Placed' → 'Out for Delivery' → 'Delivered'.",
    exampleScenario: {
      heading: "Example: Status Flow",
      flow: ["draft", "expected", "checked_in", "receiving", "closed"],
      outcome:
        "A floor worker can only start receiving against an ASN once it's 'checked_in' or 'receiving' — draft/expected ASNs don't show up on the floor yet.",
    },
    howToSteps: [
      "draft / expected: still being planned, not yet at the dock.",
      "checked_in: the truck has arrived — click 'Check In' to flip it.",
      "receiving: a floor worker has opened a receipt against it.",
      "closed: all lines are received and the receipt has been closed.",
    ],
  },
  asn_client: {
    title: "Client",
    badge: "Field • Who Owns This Stock",
    simpleMeaning:
      "The brand/client account this shipment belongs to — every unit received gets tagged to this client's inventory.",
    everydayAnalogy: "Like addressing a package to a specific tenant in a shared warehouse building.",
    exampleScenario: {
      heading: "Example: Multi-Client Warehouse",
      flow: ["Pick client", "Lines inherit client", "Inventory segregated"],
      outcome:
        "Because you run a 3PL, this keeps Client A's stock completely separate from Client B's, even in the same facility.",
    },
    howToSteps: [
      "Open the client dropdown.",
      "Search or scroll to find the brand this shipment is for.",
      "Select it — SKU lookups on this ASN will only match that client's catalog.",
    ],
  },
  asn_facility: {
    title: "Facility",
    badge: "Field • Receiving Warehouse",
    simpleMeaning: "Which physical warehouse this shipment is being delivered to.",
    everydayAnalogy: "Like picking the correct branch address when you order a delivery to a specific store location.",
    exampleScenario: {
      heading: "Example: Multi-Facility Ops",
      flow: ["Pick facility", "Dock floor workers see it", "Putaway suggests bins there"],
      outcome: "Only floor workers logged in at that facility will see this ASN on their /floor/receive screen.",
    },
    howToSteps: [
      "Open the facility dropdown.",
      "Select the warehouse receiving the shipment.",
      "Double-check this before saving — it can't be changed once receiving has started.",
    ],
  },
  asn_reference: {
    title: "Reference Number",
    badge: "Field • Carrier / PO Reference",
    simpleMeaning:
      "The shipment or purchase-order number from the supplier/carrier paperwork, so you can match this ASN to the physical bill of lading.",
    everydayAnalogy: "Like the tracking number printed on a courier's delivery slip.",
    exampleScenario: {
      heading: "Example: Matching Paperwork",
      flow: ["Supplier emails PO#1234", "Enter PO#1234 here", "Driver's paperwork matches on arrival"],
      outcome: "When the truck arrives, you can quickly confirm you're checking in the right ASN by matching this number.",
    },
    howToSteps: [
      "Copy the PO or shipment number from the supplier's paperwork or email.",
      "Paste it in exactly as written, for easy matching later.",
    ],
  },
  asn_carrier: {
    title: "Carrier",
    badge: "Field • Optional",
    simpleMeaning: "The shipping company or trucking line delivering this shipment.",
    everydayAnalogy: "Like noting 'FedEx' vs 'UPS' on a delivery log.",
    exampleScenario: {
      heading: "Example",
      flow: ["Enter 'XPO Logistics'"],
      outcome: "Helps dock staff and reports identify which carrier is late or frequently short-shipping.",
    },
    howToSteps: [
      "Type the carrier's name, if known.",
      "Leave blank if the carrier isn't confirmed yet — you can edit this later.",
    ],
  },
  asn_expected_arrival: {
    title: "Expected Arrival",
    badge: "Field • Optional",
    simpleMeaning: "The date you expect the truck to show up at the dock.",
    everydayAnalogy: "Like an ETA you'd see on a tracking page.",
    exampleScenario: {
      heading: "Example",
      flow: ["Supplier confirms Dec 10", "Enter 2026-12-10"],
      outcome: "Useful for planning dock labor and flagging ASNs that are overdue.",
    },
    howToSteps: ["Pick the date from the calendar.", "Update it if the supplier reschedules."],
  },
  check_in_asn: {
    title: "Check In",
    badge: "Action • Dock Arrival",
    simpleMeaning:
      "Marks that the truck has physically arrived at the dock, flipping the ASN to 'checked_in' so it appears on the floor.",
    everydayAnalogy: "Like hitting 'Arrived' when a food delivery driver reaches your door.",
    exampleScenario: {
      heading: "Example: Truck at the Dock",
      flow: ["Driver arrives", "Click Check In", "ASN appears on /floor/receive"],
      outcome: "Floor workers can now pick this shipment from their receiving screen and start scanning it in.",
    },
    howToSteps: [
      "Confirm the truck is physically at the dock.",
      "Click 'Check In'.",
      "Hand off to the floor team — they'll see it listed on /floor/receive.",
    ],
  },
  import_lines_csv: {
    title: "Import CSV",
    badge: "Action • Bulk Add Lines",
    simpleMeaning: "Upload a spreadsheet of expected SKUs and quantities instead of typing each line by hand.",
    everydayAnalogy: "Like pasting a whole packing list instead of retyping every item one at a time.",
    exampleScenario: {
      heading: "Example: 50-Line PO",
      flow: ["Export supplier's PO to CSV", "Upload file", "Rows become ASN lines"],
      outcome:
        "Any row with a SKU code or quantity problem is reported individually, so the rest of the file still imports successfully.",
    },
    howToSteps: [
      "Prepare a CSV with columns for SKU code and expected quantity (and UoM if needed).",
      "Click 'Import CSV' and choose the file.",
      "Review the import summary — fix and re-import only the rows that errored.",
    ],
  },
  add_line_sku: {
    title: "SKU Code",
    badge: "Field • Item Identifier",
    simpleMeaning: "The exact catalog code of the item you're expecting on this line.",
    everydayAnalogy: "Like the model number on a packing slip.",
    exampleScenario: {
      heading: "Example",
      flow: ["Type 'IND-70G'", "Resolves to 'Indomie Noodles 70g'"],
      outcome: "If the code doesn't exist yet in this client's catalog, you'll get an error telling you to add it in Catalog first.",
    },
    howToSteps: [
      "Type the SKU code exactly as it appears in the catalog.",
      "Confirm the resolved product name looks right before adding the line.",
    ],
  },
  add_line_qty: {
    title: "Expected Qty",
    badge: "Field • Planned Quantity",
    simpleMeaning: "How many units (in the chosen UoM) you expect this shipment to contain for this SKU.",
    everydayAnalogy: "Like the quantity printed on a purchase order line.",
    exampleScenario: {
      heading: "Example",
      flow: ["Enter 10 cases", "Receiving compares actual vs 10"],
      outcome:
        "If the floor ends up receiving more than ~5% over this number, the line is automatically flagged for supervisor approval.",
    },
    howToSteps: [
      "Enter the number of units expected.",
      "Make sure the UoM selector next to it matches (each / inner / case / pallet).",
    ],
  },
  add_line_uom: {
    title: "UoM (Unit of Measure)",
    badge: "Field • each / inner / case / pallet",
    simpleMeaning: "The packaging level the expected quantity is counted in.",
    everydayAnalogy:
      "Like saying '10 cases' instead of '10 individual noodle packs' — same stock, different counting unit.",
    exampleScenario: {
      heading: "Example: Case vs Each",
      flow: ["10 cases expected", "Each case = 12 units", "System tracks 120 each internally"],
      outcome:
        "Floor workers can receive by scanning whole cases, and the system converts it to eaches automatically using the SKU's packaging rules.",
    },
    howToSteps: [
      "Pick the unit the expected quantity is counted in.",
      "Make sure it matches how the supplier packs and ships this SKU.",
    ],
  },
  receipts_panel: {
    title: "Receipts",
    badge: "Section • What's Actually Arrived",
    simpleMeaning:
      "Shows every receiving session floor workers have opened against this ASN, and how much of each line has actually been scanned in.",
    everydayAnalogy: "Like a live tally sheet next to the original order, showing what's actually been delivered so far.",
    exampleScenario: {
      heading: "Example",
      flow: ["Floor opens receipt", "Scans items", "Dashboard shows progress here"],
      outcome: "You can watch receiving happen in near-real-time without walking out to the dock.",
    },
    howToSteps: [
      "Review each line's Expected vs Received quantity.",
      "Watch for lines marked 'exception' — those need your approval before the receipt can close.",
    ],
  },
  close_receipt: {
    title: "Close Receipt",
    badge: "Action • Finalize & OS&D Report",
    simpleMeaning: "Finishes this receiving session, calculates the over/short/damage (OS&D) discrepancy, and downloads a report.",
    everydayAnalogy: "Like signing off on a delivery and printing a 'what we actually got vs what we ordered' summary.",
    exampleScenario: {
      heading: "Example: End of Receiving",
      flow: ["All lines received", "Click Close Receipt", "CSV discrepancy report downloads"],
      outcome: "The report shows exactly which lines came in over or short, so you can follow up with the supplier if needed.",
    },
    howToSteps: [
      "Make sure no line is still marked 'exception' — approve or resolve those first.",
      "Click 'Close Receipt'.",
      "A CSV downloads automatically with the over/short totals per line.",
    ],
  },
  approve_exception: {
    title: "Approve Exception",
    badge: "Action • Supervisor Override",
    simpleMeaning:
      "Accepts an over-receipt (more than ~5% above the expected quantity) as correct, clearing it so the receipt can close.",
    everydayAnalogy:
      "Like a manager initialing a delivery slip that has more boxes than the order said, confirming 'yes, that's fine, keep them.'",
    exampleScenario: {
      heading: "Example: Supplier Over-Shipped",
      flow: ["120 expected, 140 received", "Flagged as exception", "Supervisor clicks Approve"],
      outcome: "Once approved, the line is no longer blocking, and the receipt can be closed normally.",
    },
    howToSteps: [
      "Review why the line is flagged (usually a quantity over the 5% tolerance).",
      "Confirm with the floor or supplier that the extra units are legitimate.",
      "Click 'Approve' to clear the exception.",
    ],
  },
  start_unplanned_receipt: {
    title: "Start Unplanned Receipt",
    badge: "Action • No ASN on File",
    simpleMeaning:
      "Lets you receive a shipment that wasn't pre-advised with an ASN — useful for walk-in drop-offs or missed paperwork.",
    everydayAnalogy: "Like accepting a surprise delivery at your door even though you weren't expecting a package that day.",
    exampleScenario: {
      heading: "Example: Surprise Pallet",
      flow: ["No ASN exists", "Tap Start Unplanned Receipt", "Scan items as normal"],
      outcome:
        "The system still tracks lots, serials, and quantities correctly — it just has no expected-quantity line to compare against, so over-receipt tolerance checks don't apply.",
    },
    howToSteps: [
      "Tap 'Start Unplanned Receipt' if no ASN is listed for this delivery.",
      "Continue scanning items exactly like a normal receipt.",
    ],
  },
  receive_quantity: {
    title: "Quantity",
    badge: "Field • How Many You're Receiving",
    simpleMeaning: "How many units of this item you're physically receiving right now, in the UoM shown.",
    everydayAnalogy: "Like counting boxes off a pallet and writing the number down.",
    exampleScenario: {
      heading: "Example",
      flow: ["Count 10 cases", "Enter 10", "System converts to 120 each"],
      outcome:
        "If this SKU is sold in cases of 12, the system automatically converts your count into the base 'each' unit behind the scenes.",
    },
    howToSteps: [
      "Count the physical units or cases in front of you.",
      "Enter that number.",
      "Double check the converted 'each' total shown below looks right.",
    ],
  },
  receive_lot: {
    title: "Lot Number",
    badge: "Field • Batch Traceability",
    simpleMeaning:
      "The manufacturer's batch/lot code printed on the item, used to trace a recall or expiry issue back to a specific production run.",
    everydayAnalogy:
      "Like the batch code stamped on a carton of milk — if there's a recall, only that batch needs pulling, not your whole stock.",
    exampleScenario: {
      heading: "Example: Recall Traceability",
      flow: ["Scan/enter lot 'L2024-08'", "Stock tagged to that lot", "Recall later traces to exact units"],
      outcome: "If this lot is ever recalled, you can instantly find every location holding it instead of searching the whole warehouse.",
    },
    howToSteps: [
      "Find the lot/batch number printed on the carton or case label.",
      "Enter it exactly as printed.",
      "If the SKU requires an expiry date too, fill that in next.",
    ],
  },
  receive_expiry: {
    title: "Expiry Date",
    badge: "Field • FEFO Rotation",
    simpleMeaning: "The expiration date for this lot, used to automatically pick the oldest-expiring stock first (FEFO).",
    everydayAnalogy: "Like rotating milk at the grocery store so the soonest-to-expire cartons sell first.",
    exampleScenario: {
      heading: "Example: FEFO in Action",
      flow: ["Lot A expires Jan", "Lot B expires Mar", "Picking always offers Lot A first"],
      outcome: "This protects your client from shipping expired stock and reduces wastage from forgotten old lots.",
    },
    howToSteps: [
      "Find the 'best before' or expiry date printed on the item.",
      "Enter it in YYYY-MM-DD form.",
      "This is only required for SKUs marked as expiry-tracked in the catalog.",
    ],
  },
  receive_container: {
    title: "Container (LPN)",
    badge: "Field • Optional Pallet/Case ID",
    simpleMeaning:
      "Optionally mints a new license-plate number (LPN) — a unique barcode for a pallet, case, tote, or cart — so this whole group of items can be moved and tracked as one unit.",
    everydayAnalogy: "Like putting a shipping label on a whole box instead of labeling every item inside it individually.",
    exampleScenario: {
      heading: "Example: Palletizing on Receipt",
      flow: ["Select 'New pallet LPN'", "System generates LPN-WH1-00042", "Putaway moves the whole pallet in one scan"],
      outcome:
        "The putaway worker can then scan one LPN barcode to move the entire pallet, instead of handling each unit separately.",
    },
    howToSteps: [
      "Choose 'No container' if items are going directly onto a shelf loose.",
      "Or choose pallet / case / tote / cart if you're building a unit load right now.",
      "The system generates and tracks the LPN automatically — no manual numbering needed.",
    ],
  },
  receive_serial: {
    title: "Scan Serial",
    badge: "Step • One-at-a-Time Unique ID",
    simpleMeaning:
      "For serial-tracked items, each individual unit must be scanned one at a time so the system knows exactly which unit is in stock.",
    everydayAnalogy: "Like registering each individual phone's IMEI number instead of just counting 'how many phones.'",
    exampleScenario: {
      heading: "Example: Serialized Electronics",
      flow: ["Scan unit 1 of 20", "Scan unit 2 of 20", "All 20 scanned, line complete"],
      outcome:
        "If a serial is already active somewhere else in the warehouse, it's rejected immediately as a duplicate — preventing the same physical unit from existing twice in the system.",
    },
    howToSteps: [
      "Scan each unit's serial number barcode one at a time.",
      "Watch the counter (e.g. '5 of 20') to track progress.",
      "Use 'Undo last scan' if you scan the wrong unit by mistake.",
    ],
  },
  putaway_suggestion: {
    title: "Suggested Location",
    badge: "System • Directed Putaway",
    simpleMeaning:
      "The system's best recommendation for where to store this item, based on existing stock, bin type, and temperature requirements.",
    everydayAnalogy:
      "Like a store clerk telling you 'put the new cereal boxes next to the existing ones on aisle 4' instead of making you guess.",
    exampleScenario: {
      heading: "Example: Suggestion Priority",
      flow: ["1. Bin already holding this SKU/lot", "2. Empty bin matching storage needs", "3. Any empty receivable bin"],
      outcome: "The reason text under the suggestion tells you exactly why that bin was picked, so you can sanity-check it before confirming.",
    },
    howToSteps: [
      "Read the suggested location and the reason shown below it.",
      "Walk to that location and confirm it matches before putting the stock there.",
      "Tap to accept, or scan the location barcode to double-check.",
    ],
  },
  putaway_scan_different: {
    title: "Scan a Different Location",
    badge: "Action • Override Suggestion",
    simpleMeaning:
      "Lets you put the item somewhere other than the system's suggestion, if the suggested bin is full, blocked, or wrong for another reason.",
    everydayAnalogy: "Like a GPS reroute — you can take a different path than the one suggested if there's a reason to.",
    exampleScenario: {
      heading: "Example: Bin Was Full",
      flow: ["Suggested bin occupied", "Tap 'Scan a Different Location'", "Scan the bin you actually used"],
      outcome: "The system still records exactly where the stock physically ended up, keeping your inventory ledger accurate even when you deviate from the suggestion.",
    },
    howToSteps: [
      "Tap 'Scan a Different Location'.",
      "Scan the barcode of the location you're actually using.",
      "The task completes against that location instead of the original suggestion.",
    ],
  },
};

interface InboundHelpTooltipProps {
  guideKey: InboundGuideKey;
  /** "light" = white-on-dark trigger icon for colored/dark buttons. */
  variant?: "default" | "light";
}

export function InboundHelpTooltip({ guideKey, variant = "default" }: InboundHelpTooltipProps) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const closeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const guide = INBOUND_GUIDES[guideKey];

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
