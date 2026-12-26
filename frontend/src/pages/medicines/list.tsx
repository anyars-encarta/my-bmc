import { useTable } from "@refinedev/react-table";
import { createColumnHelper } from "@tanstack/react-table";
import React, { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";

import { DeleteButton } from "@/components/refine-ui/buttons/delete";
import { EditButton } from "@/components/refine-ui/buttons/edit";
import { ShowButton } from "@/components/refine-ui/buttons/show";
import { DataTable } from "@/components/refine-ui/data-table/data-table";
import { ListView, ListViewHeader } from "@/components/refine-ui/views/list-view";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";

type MedicineRecord = {
  id: string;
  code: string;
  name: string;
  strength: string | null;
  brand: string | null;
  covered: boolean;
  nhisTariff: string | null;
  topup: string | null;
  selfTariff: string | null;
  active: boolean;
};

const money = (value: string | null) => value ?? "-";

export const MedicineList = () => {
  const [searchQuery, setSearchQuery] = useState("");

  const filters = useMemo(() => {
    const list: Array<{ field: string; operator: "eq" | "contains"; value: string }> = [
      {
        field: "active",
        operator: "eq" as const,
        value: "all",
      },
    ];
    const query = searchQuery.trim();
    if (query) {
      list.push({
        field: "search",
        operator: "contains" as const,
        value: query,
      });
    }
    return list;
  }, [searchQuery]);

  const columns = useMemo(() => {
    const columnHelper = createColumnHelper<MedicineRecord>();
    return [
      columnHelper.accessor("code", { id: "code", header: "Code", enableSorting: true }),
      columnHelper.accessor("name", { id: "name", header: "Name", enableSorting: true }),
      columnHelper.accessor("strength", { id: "strength", header: "Strength", cell: ({ row }) => row.original.strength || "-" }),
      columnHelper.accessor("brand", { id: "brand", header: "Brand", cell: ({ row }) => row.original.brand || "-" }),
      columnHelper.accessor("covered", {
        id: "covered",
        header: "Covered",
        cell: ({ row }) => <Badge variant={row.original.covered ? "default" : "outline"}>{row.original.covered ? "Yes" : "No"}</Badge>,
      }),
      columnHelper.accessor("nhisTariff", { id: "nhisTariff", header: "NHIS Tariff", cell: ({ row }) => money(row.original.nhisTariff) }),
      columnHelper.accessor("topup", { id: "topup", header: "Top-up", cell: ({ row }) => money(row.original.topup) }),
      columnHelper.accessor("selfTariff", { id: "selfTariff", header: "Self Tariff", cell: ({ row }) => money(row.original.selfTariff) }),
      columnHelper.accessor("active", {
        id: "active",
        header: "Status",
        cell: ({ row }) => <Badge variant={row.original.active ? "default" : "secondary"}>{row.original.active ? "Active" : "Inactive"}</Badge>,
      }),
      columnHelper.display({
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <div className="flex gap-2">
            <EditButton recordItemId={row.original.id} size="sm" />
            <ShowButton recordItemId={row.original.id} size="sm" />
            <DeleteButton recordItemId={row.original.id} size="sm" />
          </div>
        ),
        enableSorting: false,
        size: 290,
      }),
    ];
  }, []);

  const table = useTable({
    columns,
    refineCoreProps: {
      syncWithLocation: true,
      filters: { permanent: filters },
    },
  });

  const {
    refineCore: { setCurrentPage },
  } = table;

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, setCurrentPage]);

  return (
    <ListView className="space-y-4">
      <ListViewHeader title="Medicines" />
      <div className="relative w-full sm:max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          placeholder="Search by code, name, strength, or brand"
          className="pl-9"
        />
      </div>
      <DataTable table={table} />
    </ListView>
  );
};
