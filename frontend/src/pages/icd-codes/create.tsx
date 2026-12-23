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
import { GDrgPicker } from "./gdrg-picker";

type IcdCodeValues = {
  gDrg: string;
  icdCode: string;
  description: string;
  active: boolean;
};

export const IcdCodeCreate = () => {
  const navigate = useNavigate();
  const form = useForm<BaseRecord, HttpError, IcdCodeValues>({
    defaultValues: {
      gDrg: "",
      icdCode: "",
      description: "",
      active: true,
    },
  });

  const {
    refineCore: { onFinish },
    formState: { isSubmitting },
  } = form;

  const onSubmit: SubmitHandler<IcdCodeValues> = async (values) => {
    await onFinish(values);
  };

  return (
    <CreateView className="space-y-4">
      <CreateViewHeader title="Create ICD Code" />
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
          <FormField control={form.control} name="gDrg" rules={{ required: "G-DRG is required" }} render={({ field }) => (
            <FormItem>
              <FormLabel>Diagnosis G-DRG</FormLabel>
              <FormControl><GDrgPicker value={field.value || ""} onChange={field.onChange} disabled={isSubmitting} /></FormControl>
              <FormMessage />
            </FormItem>
          )} />
          <FormField control={form.control} name="icdCode" rules={{ required: "ICD code is required" }} render={({ field }) => (
            <FormItem>
              <FormLabel>ICD Code</FormLabel>
              <FormControl><Input {...field} value={field.value || ""} placeholder="Enter ICD code" /></FormControl>
              <FormMessage />
            </FormItem>
          )} />
          <FormField control={form.control} name="description" rules={{ required: "Description is required" }} render={({ field }) => (
            <FormItem>
              <FormLabel>Description</FormLabel>
              <FormControl><Input {...field} value={field.value || ""} placeholder="Enter diagnosis description" /></FormControl>
              <FormMessage />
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
              {isSubmitting ? <span className="inline-flex items-center gap-2"><PageLoader inline />Creating...</span> : "Create ICD Code"}
            </Button>
            <Button type="button" variant="outline" className="cursor-pointer" onClick={() => navigate(-1)}>Cancel</Button>
          </div>
        </form>
      </Form>
    </CreateView>
  );
};
