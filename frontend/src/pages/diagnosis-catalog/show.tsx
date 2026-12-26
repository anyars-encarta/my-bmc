import { useShow } from "@refinedev/core";

import { ShowView, ShowViewHeader } from "@/components/refine-ui/views/show-view";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type DiagnosisCatalogRecord = {
  gDrg: string;
  name: string;
  covered: boolean;
  nhisTariff: string | null;
  topup: string | null;
  selfTariff: string | null;
  active: boolean;
};

const amount = (value: string | null) => value ?? "-";

export const DiagnosisCatalogShow = () => {
  const { result: record } = useShow<DiagnosisCatalogRecord>({});

  return (
    <ShowView className="space-y-4">
      <ShowViewHeader title="Diagnosis Details" />
      <Card>
        <CardHeader>
          <CardTitle>{record?.name ?? "-"}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium">G-DRG</h4>
              <p className="text-sm text-muted-foreground">{record?.gDrg ?? "-"}</p>
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium">Covered</h4>
              <Badge variant={record?.covered ? "default" : "outline"}>{record?.covered ? "Yes" : "No"}</Badge>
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
            <div>
              <h4 className="mb-2 text-sm font-medium">Status</h4>
              <Badge variant={record?.active ? "default" : "secondary"}>{record?.active ? "Active" : "Inactive"}</Badge>
            </div>
          </div>
        </CardContent>
      </Card>
    </ShowView>
  );
};
