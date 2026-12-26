import { useShow } from "@refinedev/core";

import { ShowView, ShowViewHeader } from "@/components/refine-ui/views/show-view";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type IcdCodeRecord = {
  gDrg: string;
  icdCode: string;
  description: string;
  active: boolean;
};

export const IcdCodeShow = () => {
  const { result: record } = useShow<IcdCodeRecord>({});

  return (
    <ShowView className="space-y-4">
      <ShowViewHeader title="ICD Code Details" />
      <Card>
        <CardHeader>
          <CardTitle>{record?.icdCode ?? "-"}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium">Diagnosis G-DRG</h4>
              <p className="text-sm text-muted-foreground">{record?.gDrg ?? "-"}</p>
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium">Status</h4>
              <Badge variant={record?.active ? "default" : "secondary"}>{record?.active ? "Active" : "Inactive"}</Badge>
            </div>
            <div className="sm:col-span-2">
              <h4 className="mb-2 text-sm font-medium">Description</h4>
              <p className="text-sm text-muted-foreground">{record?.description ?? "-"}</p>
            </div>
          </div>
        </CardContent>
      </Card>
    </ShowView>
  );
};
