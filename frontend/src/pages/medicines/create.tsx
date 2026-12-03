import { BaseRecord, HttpError } from "@refinedev/core";
import { useForm } from "@refinedev/react-hook-form";
import { SubmitHandler } from "react-hook-form";
import { useNavigate } from "react-router";

import PageLoader from "@/components/PageLoader";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { CreateView, CreateViewHeader } from "@/components/refine-ui/views/create-view";

type MedicineValues = {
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

const toAmount = (value: string | null) => value?.trim() ? value.trim() : null;

export const MedicineCreate = () => {
  const navigate = useNavigate();
  const form = useForm<BaseRecord, HttpError, MedicineValues>({
    refineCoreProps: {},
    defaultValues: {
      code: "",
      name: "",
      strength: null,
      brand: null,
      covered: false,
      nhisTariff: null,
      topup: null,
      selfTariff: null,
      active: true,
    },
  });

  const {
    refineCore: { onFinish },
    formState: { isSubmitting },
  } = form;

  const onSubmit: SubmitHandler<MedicineValues> = async (values) => {
    await onFinish({
      ...values,
      strength: values.strength?.trim() || null,
      brand: values.brand?.trim() || null,
      nhisTariff: toAmount(values.nhisTariff),
      topup: toAmount(values.topup),
      selfTariff: toAmount(values.selfTariff),
    });
  };

  return (
    <CreateView className="space-y-4">
      <CreateViewHeader title="Create Medicine" />
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
          <FormField control={form.control} name="code" rules={{ required: "Code is required" }} render={({ field }) => (
            <FormItem>
              <FormLabel>Code</FormLabel>
              <FormControl><Input {...field} value={field.value || ""} placeholder="Enter medicine code" /></FormControl>
              <FormMessage />
            </FormItem>
          )} />
          <FormField control={form.control} name="name" rules={{ required: "Name is required" }} render={({ field }) => (
            <FormItem>
              <FormLabel>Name</FormLabel>
              <FormControl><Input {...field} value={field.value || ""} placeholder="Enter medicine name" /></FormControl>
              <FormMessage />
            </FormItem>
          )} />
          <FormField control={form.control} name="strength" render={({ field }) => (
            <FormItem>
              <FormLabel>Strength</FormLabel>
              <FormControl><Input {...field} value={field.value || ""} placeholder="Enter medicine strength" /></FormControl>
              <FormMessage />
            </FormItem>
          )} />
          <FormField control={form.control} name="brand" render={({ field }) => (
            <FormItem>
              <FormLabel>Brand</FormLabel>
              <FormControl><Input {...field} value={field.value || ""} placeholder="Enter brand name (optional)" /></FormControl>
              <FormMessage />
            </FormItem>
          )} />
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField control={form.control} name="nhisTariff" render={({ field }) => (
              <FormItem>
                <FormLabel>NHIS Tariff</FormLabel>
                <FormControl><Input {...field} type="number" min="0" step="any" value={field.value || ""} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="topup" render={({ field }) => (
              <FormItem>
                <FormLabel>Top-up</FormLabel>
                <FormControl><Input {...field} type="number" min="0" step="any" value={field.value || ""} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="selfTariff" render={({ field }) => (
              <FormItem>
                <FormLabel>Self Tariff</FormLabel>
                <FormControl><Input {...field} type="number" min="0" step="any" value={field.value || ""} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />
          </div>
          <FormField control={form.control} name="covered" render={({ field }) => (
            <FormItem className="flex items-center justify-between rounded-md border p-3">
              <FormLabel>Covered</FormLabel>
              <FormControl><Switch checked={!!field.value} onCheckedChange={field.onChange} /></FormControl>
            </FormItem>
          )} />
          <FormField control={form.control} name="active" render={({ field }) => (
            <FormItem className="flex items-center justify-between rounded-md border p-3">
              <FormLabel>Active</FormLabel>
              <FormControl><Switch checked={!!field.value} onCheckedChange={field.onChange} /></FormControl>
            </FormItem>
          )} />
          <div className="flex gap-2">
            <Button type="submit" className="cursor-pointer" {...form.saveButtonProps} disabled={isSubmitting}>
              {isSubmitting ? <span className="inline-flex items-center gap-2"><PageLoader inline />Creating...</span> : "Create Medicine"}
            </Button>
            <Button type="button" variant="outline" className="cursor-pointer" onClick={() => navigate(-1)}>Cancel</Button>
          </div>
        </form>
      </Form>
    </CreateView>
  );
};
