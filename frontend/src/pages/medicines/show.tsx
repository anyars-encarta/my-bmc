import { useShow } from "@refinedev/core";

import { ShowView, ShowViewHeader } from "@/components/refine-ui/views/show-view";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type MedicineRecord = {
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

const amount = (value: string | null) => value ?? "-";

export const MedicineShow = () => {
  const { result: record } = useShow<MedicineRecord>({});

  return (
    <ShowView className="space-y-4">
      <ShowViewHeader title="Medicine Details" />
      <Card>
        <CardHeader>
          <CardTitle>{record?.name ?? "-"}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium">Code</h4>
              <p className="text-sm text-muted-foreground">{record?.code ?? "-"}</p>
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium">Strength</h4>
              <p className="text-sm text-muted-foreground">{record?.strength ?? "-"}</p>
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium">Brand</h4>
              <p className="text-sm text-muted-foreground">{record?.brand ?? "-"}</p>
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium">Covered</h4>
              <Badge variant={record?.covered ? "default" : "outline"}>{record?.covered ? "Yes" : "No"}</Badge>
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium">Status</h4>
              <Badge variant={record?.active ? "default" : "secondary"}>{record?.active ? "Active" : "Inactive"}</Badge>
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium">NHIS Tariff</h4>
              <p className="text-sm text-muted-foreground">{amount(record?.nhisTariff ?? null)}</p>
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium">Top-up</h4>
              <p className="text-sm text-muted-foreground">{amount(record?.topup ?? null)}</p>
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium">Self Tariff</h4>
              <p className="text-sm text-muted-foreground">{amount(record?.selfTariff ?? null)}</p>
            </div>
          </div>
        </CardContent>
      </Card>
    </ShowView>
  );
};
