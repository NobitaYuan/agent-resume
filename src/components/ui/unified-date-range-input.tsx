
import { DateInput } from "@heroui/date-input";
import { HeroUIProvider } from "@heroui/react";
import { CalendarDate, parseDate } from "@internationalized/date";
import { useMemo } from "react";
import { cn } from "@/lib/utils";

import { useLocale } from "@/i18n/compat/client";

interface UnifiedDateRangeInputProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  placeholder?: string;
  className?: string;
}

const SEPARATOR = " - ";
const PRESENT_VALUES = new Set(["至今", "Present", "Now"]);

const parsePart = (part: string): CalendarDate | null => {
  if (!part) return null;
  const cleanPart = part.trim();
  if (PRESENT_VALUES.has(cleanPart)) return null;

  try {
    let isoStr = cleanPart.replace(/[./]/g, "-");
    if (isoStr.length === 7) isoStr += "-01";
    if (isoStr.length === 4) isoStr += "-01-01";
    return parseDate(isoStr);
  } catch {
    return null;
  }
};

const parseRange = (rangeValue: string) => {
  if (!rangeValue) return { start: null, end: null };

  let startStr = "";
  let endStr = "";

  if (rangeValue.includes(SEPARATOR)) {
    [startStr, endStr] = rangeValue.split(SEPARATOR);
  } else {
    // A single ISO month (2024-05) contains a dash but has no end date.
    const start = parsePart(rangeValue);
    if (start) return { start, end: null };
    const match = rangeValue.match(/^([^\s]+)\s*(?:-|–|—)\s*([^\s]+)$/);
    if (match) {
      startStr = match[1];
      endStr = match[2];
    } else {
      startStr = rangeValue;
    }
  }

  return { start: parsePart(startStr), end: parsePart(endStr) };
};

export function UnifiedDateRangeInput({
  value,
  onChange,
  className,
}: UnifiedDateRangeInputProps) {
  const currentLocale = useLocale();
  const dateLocale = currentLocale === "en" ? "en-US" : "zh-CN";

  const range = useMemo(() => parseRange(value), [value]);

  const isPresent = value.includes("至今") || value.includes("Present");

  const updateValue = (
    newStart: CalendarDate | null,
    newEnd: CalendarDate | null
  ) => {
    const format = (d: CalendarDate) =>
      `${d.year}/${d.month.toString().padStart(2, "0")}`;

    const startStr = newStart ? format(newStart) : "";
    const endStr = isPresent ? (currentLocale === "en" ? "Present" : "至今") : (newEnd ? format(newEnd) : "");

    if (!startStr && !endStr) {
      onChange("");
      return;
    }

    if (startStr && !endStr) {
      onChange(startStr);
      return;
    }

    onChange(`${startStr}${SEPARATOR}${endStr}`);
  };

  return (
    <div className={cn("w-full", className)}>
      <HeroUIProvider locale={dateLocale}>
        <div className="flex items-center gap-2">
          <div className="flex-1">
            <DateInput
              value={range.start}
              onChange={newStart => updateValue(newStart, range.end)}
              variant="bordered"
              granularity={"month" as any}
              shouldForceLeadingZeros
              aria-label={currentLocale === "en" ? "Start date" : "开始日期"}
              classNames={{
                inputWrapper:
                  "bg-background hover:bg-muted/20 h-9 min-h-0 py-0 px-3 shadow-sm ring-1 ring-inset ring-input border-0",
                innerWrapper: "pb-0",
              }}
            />
          </div>
          <span className="text-muted-foreground">-</span>
          <div className="flex-1 relative">
            <DateInput
              value={isPresent ? null : range.end}
              onChange={newEnd => updateValue(range.start, newEnd)}
              variant="bordered"
              granularity={"month" as any}
              shouldForceLeadingZeros
              aria-label={currentLocale === "en" ? "End date" : "结束日期"}
              isDisabled={isPresent}
              className={cn(isPresent && "opacity-50")}
              classNames={{
                inputWrapper:
                  "bg-background hover:bg-muted/20 h-9 min-h-0 py-0 px-3 shadow-sm ring-1 ring-inset ring-input border-0",
                innerWrapper: "pb-0",
              }}
            />
          </div>
        </div>
      </HeroUIProvider>
    </div>
  );

}
