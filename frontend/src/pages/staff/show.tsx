import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router";

import { ShowView, ShowViewHeader } from "@/components/refine-ui/views/show-view";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useGetIdentity, useShow, useNotification } from "@refinedev/core";
import { BACKEND_BASE_URL } from "@/constants";
import { createAuthHeaders } from "@/providers/me";
import type {
  JobRoleRecord,
  OrgUnitRecord,
  ShiftTypeRecord,
  StaffLicenseRecord,
  StaffRecord,
} from "@/types/domain";
import { licensingBodyOptions } from "@/constants/options";
import PageLoader from "@/components/PageLoader";
import { StaffAssignments } from "./assignments";
import { StaffAttendanceCredentials } from "./attendance-credentials";
import { StaffDeactivation } from "./deactivate";
import { canReadStaffAssignments, canWriteStaffAssignments } from "@/lib/workforce-access";

const apiBase = BACKEND_BASE_URL.replace(/\/+$/, "");

type NewLicense = {
  licensingBody: StaffLicenseRecord["licensingBody"];
  licenceNo: string;
  issuedOn: string;
  expiresOn: string;
  verifiedAt: string;
  status: StaffLicenseRecord["status"];
};

const toDateInput = (value?: string | null) => value ? value.slice(0, 10) : "";

export const StaffShow = () => {
  const { id } = useParams();
  const staffId = id ?? "";
  const { result: record } = useShow<StaffRecord>({});
  const { open: notify } = useNotification();
  const { data: identity } = useGetIdentity<{ role?: string; roles?: string[] }>();
  const identityRoles = identity?.roles ?? (identity?.role ? [identity.role] : []);
  const canReadAssignments = canReadStaffAssignments(identity);
  const canWriteAssignments = canWriteStaffAssignments(identity);
  const canWriteAttendanceCredentials = identityRoles.some((role) =>
    ["super_admin", "hospital_admin", "hr_manager"].includes(role),
  );
  const [licenses, setLicenses] = useState<StaffLicenseRecord[]>([]);
  const [orgUnitLabels, setOrgUnitLabels] = useState<Record<string, string>>({});
  const [jobRoleLabels, setJobRoleLabels] = useState<Record<string, string>>({});
  const [shiftTypeLabels, setShiftTypeLabels] = useState<Record<string, string>>({});
  const [savingLicense, setSavingLicense] = useState(false);
  const [savingEditedLicenseId, setSavingEditedLicenseId] = useState<string | null>(null);
  const [deactivated, setDeactivated] = useState(false);
  const [editingLicenseId, setEditingLicenseId] = useState<string | null>(null);
  const [newLicense, setNewLicense] = useState<NewLicense>({
    licensingBody: "MDC",
    licenceNo: "",
    issuedOn: "",
    expiresOn: "",
    verifiedAt: "",
    status: "ACTIVE",
  });
  const [editingLicense, setEditingLicense] = useState<NewLicense>({
    licensingBody: "MDC",
    licenceNo: "",
    issuedOn: "",
    expiresOn: "",
    verifiedAt: "",
    status: "ACTIVE",
  });
  const licenseEditSessionRef = useRef(0);
  const [editingInitialVerifiedAt, setEditingInitialVerifiedAt] = useState<string | null>(null);

  const initials = `${record?.firstName?.[0] ?? ""}${record?.lastName?.[0] ?? ""}`
    .trim()
    .toUpperCase() || "S";

  const loadLicenses = async () => {
    if (!staffId) return;
    const response = await fetch(`${apiBase}/v1/staff/${staffId}/licenses`, {
      credentials: "include",
      headers: createAuthHeaders(),
    });
    const payload = (await response.json()) as { data?: StaffLicenseRecord[]; message?: string };
    if (!response.ok) {
      throw new Error(payload.message || "Failed to load staff licenses.");
    }
    setLicenses(payload.data ?? []);
  };

  const fetchPaged = async <T,>(resourcePath: string) => {
    const records: T[] = [];
    let page = 1;

    while (true) {
      const response = await fetch(`${apiBase}/v1/${resourcePath}?page=${page}&limit=200`, {
        credentials: "include",
        headers: createAuthHeaders(),
      });
      if (!response.ok) {
        throw new Error(`Failed to load ${resourcePath}: ${response.status}`);
      }

      const payload = (await response.json()) as {
        data?: T[];
        pagination?: { hasMore?: boolean };
      };

      records.push(...(payload.data ?? []));
      if (!payload.pagination?.hasMore) {
        break;
      }

      page += 1;
    }

    return records;
  };

  const loadReferenceLabels = async () => {
    const [orgUnitsResult, jobRolesResult, shiftTypesResult] = await Promise.allSettled([
      fetchPaged<OrgUnitRecord>("org-units"),
      fetchPaged<JobRoleRecord>("job-roles"),
      fetchPaged<ShiftTypeRecord>("shift-types"),
    ]);
    if (orgUnitsResult.status === "fulfilled") {
      setOrgUnitLabels(
        Object.fromEntries(
          orgUnitsResult.value.map((unit) => [unit.id, `${unit.name} (${unit.code})`]),
        ),
      );
    }
    if (jobRolesResult.status === "fulfilled") {
      setJobRoleLabels(
        Object.fromEntries(jobRolesResult.value.map((role) => [role.id, role.name])),
      );
    }
    if (shiftTypesResult.status === "fulfilled") {
      setShiftTypeLabels(
        Object.fromEntries(
          shiftTypesResult.value.map((shiftType) => [shiftType.id, shiftType.name]),
        ),
      );
    }

    const failures = [orgUnitsResult, jobRolesResult, shiftTypesResult]
      .filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failures.length > 0) {
      notify?.({
        type: "error",
        message: failures
          .map(({ reason }) => reason instanceof Error ? reason.message : "Failed to load staff reference data.")
          .join(" "),
      });
    }
  };

  useEffect(() => {
    loadLicenses().catch((error) => {
      notify?.({ type: "error", message: error instanceof Error ? error.message : "Failed to load licenses." });
    });
    loadReferenceLabels();
  }, [notify, staffId]);

  const createLicense = async () => {
    if (!staffId) return;
    if (!newLicense.licenceNo.trim() || !newLicense.expiresOn) {
      notify?.({ type: "error", message: "License number and expiry date are required." });
      return;
    }

    try {
      setSavingLicense(true);
      const response = await fetch(`${apiBase}/v1/staff/${staffId}/licenses`, {
        method: "POST",
        credentials: "include",
        headers: createAuthHeaders(),
        body: JSON.stringify({
          ...newLicense,
          licenceNo: newLicense.licenceNo.trim(),
          issuedOn: newLicense.issuedOn || undefined,
          verifiedAt: newLicense.verifiedAt || null,
        }),
      });
      const payload = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(payload.message || "Failed to save license.");
      }
      notify?.({ type: "success", message: "License saved." });
      setNewLicense({
        licensingBody: "MDC",
        licenceNo: "",
        issuedOn: "",
        expiresOn: "",
        verifiedAt: "",
        status: "ACTIVE",
      });
      await loadLicenses();
    } catch (error) {
      notify?.({ type: "error", message: error instanceof Error ? error.message : "Failed to save license." });
    } finally {
      setSavingLicense(false);
    }
  };

  const startEditingLicense = (license: StaffLicenseRecord) => {
    if (savingEditedLicenseId) return;
    licenseEditSessionRef.current += 1;
    setEditingLicenseId(license.id);
    setEditingInitialVerifiedAt(toDateInput(license.verifiedAt) || null);
    setEditingLicense({
      licensingBody: license.licensingBody,
      licenceNo: license.licenceNo,
      issuedOn: toDateInput(license.issuedOn),
      expiresOn: toDateInput(license.expiresOn),
      verifiedAt: toDateInput(license.verifiedAt),
      status: license.status,
    });
  };

  const cancelEditingLicense = () => {
    licenseEditSessionRef.current += 1;
    setEditingLicenseId(null);
    setSavingEditedLicenseId(null);
    setEditingInitialVerifiedAt(null);
    setEditingLicense({
      licensingBody: "MDC",
      licenceNo: "",
      issuedOn: "",
      expiresOn: "",
      verifiedAt: "",
      status: "ACTIVE",
    });
  };

  const saveEditedLicense = async (licenseId: string) => {
    if (!staffId) return;
    if (!editingLicense.licenceNo.trim() || !editingLicense.expiresOn) {
      notify?.({ type: "error", message: "License number and expiry date are required." });
      return;
    }

    const editSession = licenseEditSessionRef.current;
    try {
      setSavingEditedLicenseId(licenseId);
      const editingPayload: Record<string, unknown> = { ...editingLicense };
      delete editingPayload.verifiedAt;
      const updatePayload: Record<string, unknown> = {
        ...editingPayload,
        licenceNo: editingLicense.licenceNo.trim(),
        issuedOn: editingLicense.issuedOn || null,
      };
      const nextVerifiedAt = editingLicense.verifiedAt || null;
      if (nextVerifiedAt !== (editingInitialVerifiedAt || null)) {
        updatePayload.verifiedAt = nextVerifiedAt;
      }
      const response = await fetch(`${apiBase}/v1/staff/${staffId}/licenses/${licenseId}`, {
        method: "PATCH",
        credentials: "include",
        headers: createAuthHeaders(),
        body: JSON.stringify(updatePayload),
      });
      const responsePayload = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(responsePayload.message || "Failed to update license.");
      }
      notify?.({ type: "success", message: "License updated." });
      try {
        await loadLicenses();
      } catch {
        notify?.({ type: "error", message: "License updated, but the latest license list could not be refreshed." });
      }
      if (licenseEditSessionRef.current === editSession) {
        cancelEditingLicense();
      }
    } catch (error) {
      notify?.({ type: "error", message: error instanceof Error ? error.message : "Failed to update license." });
    } finally {
      if (licenseEditSessionRef.current === editSession) {
        setSavingEditedLicenseId((current) => (current === licenseId ? null : current));
      }
    }
  };

  return (
    <ShowView className="space-y-4">
      <ShowViewHeader title="Staff Profile" />
      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <Avatar className="size-12 border">
              <AvatarImage src={record?.imageUrl ?? ""} alt={`${record?.firstName ?? ""} ${record?.lastName ?? ""}`.trim()} />
              <AvatarFallback>{initials}</AvatarFallback>
            </Avatar>
            <CardTitle>
              {record?.firstName} {record?.lastName}
            </CardTitle>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <DataItem label="Employee ID" value={record?.employeeId} />
          <DataItem label="Email" value={record?.email} />
          <DataItem
            label="Org Unit"
            value={
              record?.orgUnitId
                ? orgUnitLabels[record.orgUnitId] ?? "Unassigned"
                : "Unassigned"
            }
          />
          <DataItem label="Department" value={record?.department} />
          <DataItem label="Position" value={record?.position} />
          <DataItem label="Phone" value={record?.phone} />
          <DataItem label="Staff Category" value={record?.staffCategory} />
          <DataItem label="Schedule Mode" value={record?.scheduleMode} />
          <DataItem
            label="Job Role"
            value={
              record?.jobRoleId
                ? jobRoleLabels[record.jobRoleId] ?? "Not assigned"
                : "Not assigned"
            }
          />
          <DataItem
            label="Default Shift Type"
            value={
              record?.defaultShiftTypeId
                ? shiftTypeLabels[record.defaultShiftTypeId] ?? "Not assigned"
                : "Not assigned"
            }
          />
          <DataItem label="MoMo Number" value={record?.momoNumber} />
          <DataItem label="MoMo Name" value={record?.momoName} />
          <div className="space-y-1">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Status</p>
            <Badge>{deactivated ? "inactive" : record?.status || "-"}</Badge>
          </div>
        </CardContent>
      </Card>

      {canWriteAttendanceCredentials ? (
        <StaffAttendanceCredentials
          staffId={staffId}
          name={`${record?.firstName ?? ""} ${record?.lastName ?? ""}`.trim()}
          employeeId={record?.employeeId ?? ""}
          position={record?.position}
          imageUrl={record?.imageUrl}
        />
      ) : null}

      {canReadAssignments ? <StaffAssignments staffId={staffId} /> : null}
      {canWriteAssignments ? (
        <StaffDeactivation
          staffId={staffId}
          status={deactivated ? "inactive" : record?.status}
          onDeactivated={() => setDeactivated(true)}
        />
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Professional Licences</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-6">
            <div className="space-y-1.5">
              <Label htmlFor="new-license-body">Body</Label>
              <Select
                value={newLicense.licensingBody}
                onValueChange={(value) =>
                  setNewLicense((current) => ({ ...current, licensingBody: value as NewLicense["licensingBody"] }))
                }
              >
                <SelectTrigger id="new-license-body">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {licensingBodyOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-license-no">Licence No</Label>
              <Input
                id="new-license-no"
                value={newLicense.licenceNo}
                onChange={(event) =>
                  setNewLicense((current) => ({ ...current, licenceNo: event.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-license-issued-on">Issued On</Label>
              <Input
                id="new-license-issued-on"
                type="date"
                value={newLicense.issuedOn}
                onChange={(event) =>
                  setNewLicense((current) => ({ ...current, issuedOn: event.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-license-expires-on">Expires On</Label>
              <Input
                id="new-license-expires-on"
                type="date"
                value={newLicense.expiresOn}
                onChange={(event) =>
                  setNewLicense((current) => ({ ...current, expiresOn: event.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-license-verified-on">Verified On</Label>
              <Input
                id="new-license-verified-on"
                type="date"
                value={newLicense.verifiedAt}
                onChange={(event) =>
                  setNewLicense((current) => ({ ...current, verifiedAt: event.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-license-status">Status</Label>
              <Select
                value={newLicense.status}
                onValueChange={(value) =>
                  setNewLicense((current) => ({ ...current, status: value as NewLicense["status"] }))
                }
              >
                <SelectTrigger id="new-license-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["ACTIVE", "EXPIRED", "SUSPENDED", "REVOKED"].map((status) => (
                    <SelectItem key={status} value={status}>
                      {status}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <Button className="cursor-pointer" onClick={createLicense} disabled={savingLicense}>
            {savingLicense ? (
              <span className="inline-flex items-center gap-2">
                <PageLoader inline />
                Adding...
              </span>
            ) : "Add License"}
          </Button>

          <div className="space-y-2">
            {licenses.length === 0 ? (
              <p className="text-sm text-muted-foreground">No licenses recorded.</p>
            ) : (
              licenses.map((license) => (
                <div key={license.id} className="rounded-md border border-border px-3 py-2 text-sm">
                  {editingLicenseId === license.id ? (
                    <div className="space-y-3">
                      {(() => {
                        const isSavingCurrentEdit = savingEditedLicenseId === license.id;
                        return (
                          <>
                      <div className="grid gap-3 md:grid-cols-6">
                        <div className="space-y-1.5">
                          <Label htmlFor={`edit-license-body-${license.id}`}>Body</Label>
                          <Select
                            value={editingLicense.licensingBody}
                            disabled={isSavingCurrentEdit}
                            onValueChange={(value) =>
                              setEditingLicense((current) => ({ ...current, licensingBody: value as NewLicense["licensingBody"] }))
                            }
                          >
                            <SelectTrigger id={`edit-license-body-${license.id}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {licensingBodyOptions.map((option) => (
                                <SelectItem key={option.value} value={option.value}>
                                  {option.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor={`edit-license-no-${license.id}`}>Licence No</Label>
                          <Input
                            id={`edit-license-no-${license.id}`}
                            value={editingLicense.licenceNo}
                            disabled={isSavingCurrentEdit}
                            onChange={(event) =>
                              setEditingLicense((current) => ({ ...current, licenceNo: event.target.value }))
                            }
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor={`edit-license-issued-on-${license.id}`}>Issued On</Label>
                          <Input
                            id={`edit-license-issued-on-${license.id}`}
                            type="date"
                            value={editingLicense.issuedOn}
                            disabled={isSavingCurrentEdit}
                            onChange={(event) =>
                              setEditingLicense((current) => ({ ...current, issuedOn: event.target.value }))
                            }
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor={`edit-license-expires-on-${license.id}`}>Expires On</Label>
                          <Input
                            id={`edit-license-expires-on-${license.id}`}
                            type="date"
                            value={editingLicense.expiresOn}
                            disabled={isSavingCurrentEdit}
                            onChange={(event) =>
                              setEditingLicense((current) => ({ ...current, expiresOn: event.target.value }))
                            }
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor={`edit-license-verified-on-${license.id}`}>Verified On</Label>
                          <Input
                            id={`edit-license-verified-on-${license.id}`}
                            type="date"
                            value={editingLicense.verifiedAt}
                            disabled={isSavingCurrentEdit}
                            onChange={(event) =>
                              setEditingLicense((current) => ({ ...current, verifiedAt: event.target.value }))
                            }
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor={`edit-license-status-${license.id}`}>Status</Label>
                          <Select
                            value={editingLicense.status}
                            disabled={isSavingCurrentEdit}
                            onValueChange={(value) =>
                              setEditingLicense((current) => ({ ...current, status: value as NewLicense["status"] }))
                            }
                          >
                            <SelectTrigger id={`edit-license-status-${license.id}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {["ACTIVE", "EXPIRED", "SUSPENDED", "REVOKED"].map((status) => (
                                <SelectItem key={status} value={status}>
                                  {status}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          className="cursor-pointer"
                          onClick={() => void saveEditedLicense(license.id)}
                          disabled={isSavingCurrentEdit}
                        >
                          {isSavingCurrentEdit ? (
                            <span className="inline-flex items-center gap-2">
                              <PageLoader inline />
                              Saving...
                            </span>
                          ) : "Save"}
                        </Button>
                        <Button size="sm" variant="outline" className="cursor-pointer" onClick={cancelEditingLicense} disabled={isSavingCurrentEdit}>
                          Cancel
                        </Button>
                      </div>
                          </>
                        );
                      })()}
                    </div>
                  ) : (
                    <>
                      <div className="font-medium">
                        {license.licensingBody} — {license.licenceNo}
                      </div>
                      <div className="text-muted-foreground">
                        Expires {license.expiresOn} · Status {license.status}
                        {license.verifiedAt ? ` · Verified ${toDateInput(license.verifiedAt)}` : " · Not verified"}
                      </div>
                      <div className="mt-2">
                        <Button size="sm" variant="outline" className="cursor-pointer" onClick={() => startEditingLicense(license)}>
                          Edit
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>
    </ShowView>
  );
};

function DataItem({ label, value }: { label: string; value?: string }) {
  return (
    <div className="space-y-1">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="text-sm font-medium">{value || "-"}</p>
    </div>
  );
}
