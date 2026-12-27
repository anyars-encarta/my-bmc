import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useDebouncedValue } from "@/hooks/use-registry";
import { clinicalRequest, withQuery } from "@/lib/clinical-api";
import { errorMessage } from "@/lib/patients-api";
import { toast } from "sonner";

type DiagnosisCatalogSearchRow = { gDrg: string; name: string };
type GDrgOption = { value: string; label: string };

export function GDrgPicker({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState<GDrgOption[]>([]);
  const query = useDebouncedValue(term.trim(), 250);
  const selected = value ? options.find((option) => option.value === value) : null;

  useEffect(() => {
    if (!open || query.length < 2) {
      setLoading(false);
      setOptions(selected ? [selected] : []);
      return;
    }
    let active = true;
    setLoading(true);
    setOptions(selected ? [selected] : []);
    clinicalRequest<DiagnosisCatalogSearchRow[]>(withQuery("diagnosis-catalog", { q: query, limit: 30, active: "all" }))
      .then(({ data }) => {
        if (!active) return;
        const rows = data.map((row) => ({ value: row.gDrg, label: `${row.gDrg} · ${row.name}` }));
        setOptions(selected ? [selected, ...rows.filter((row) => row.value !== selected.value)] : rows);
      })
      .catch((error: unknown) => { if (active) toast.error(errorMessage(error, "Diagnosis search failed.")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open, query, selected]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled} className="w-full justify-start font-normal">
          <span className="truncate">{selected?.label ?? (value || "Select diagnosis G-DRG")}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput value={term} onValueChange={setTerm} placeholder="Search diagnosis G-DRG or name" />
          <CommandList>
            {query.length < 2 ? <CommandEmpty>Type at least two characters.</CommandEmpty> : null}
            {loading ? <CommandEmpty>Searching…</CommandEmpty> : null}
            {!loading && query.length >= 2 && options.length === 0 ? <CommandEmpty>No matches found.</CommandEmpty> : null}
            {options.map((option) => (
              <CommandItem key={option.value} value={option.value} onSelect={() => {
                onChange(option.value);
                setTerm("");
                setOpen(false);
              }}>
                {option.label}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
