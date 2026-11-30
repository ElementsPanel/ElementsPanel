import {
  validatePluginSettings,
  type PluginChangeResult,
  type PluginSettingField,
  type PluginSettingsPage
} from "mcsmanager-common";

type DeclaredSettingField = PluginSettingField & { asyncOptions?: boolean };

interface SettingsDeclaration {
  page?(): PluginSettingsPage;
  restartRequired?: boolean;
  fields(): DeclaredSettingField[];
  loadFields?(): Promise<DeclaredSettingField[]>;
  loadOptions?(key: string): Promise<unknown>;
  read(): Record<string, unknown> | Promise<Record<string, unknown>>;
  write(values: Record<string, unknown>): void | Promise<void>;
  defaults?(): Record<string, unknown>;
  reset?(): void | Promise<void>;
}

export function settingsFields<T extends PluginSettingField>(
  forms: Array<{
    fields(): T[];
    page?(): PluginSettingsPage;
  }>
): T[] {
  const fields: T[] = [];
  for (const form of forms) {
    const page = form.page?.();
    fields.push(
      ...form.fields().map((field) => (page && !field.page ? { ...field, page } : field))
    );
  }
  return fields;
}

/** Resolve fields that need remote data, such as market-provided option lists. */
export async function settingsFieldsAsync<T extends PluginSettingField>(
  forms: Array<{
    fields(): T[];
    loadFields?(): Promise<T[]>;
    page?(): PluginSettingsPage;
  }>
): Promise<T[]> {
  const fields: T[] = [];
  for (const form of forms) {
    const page = form.page?.();
    const resolved = form.loadFields ? await form.loadFields() : form.fields();
    fields.push(...resolved.map((field) => (page && !field.page ? { ...field, page } : field)));
  }
  return fields;
}

function fieldValues(fields: PluginSettingField[], values: Record<string, unknown>) {
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    if (
      field.key &&
      field.type !== "link" &&
      Object.prototype.hasOwnProperty.call(values, field.key)
    )
      result[field.key] = values[field.key];
  }
  return result;
}

function validateSettings(
  form: SettingsDeclaration,
  fields: DeclaredSettingField[],
  values: Record<string, unknown>
) {
  // The plugin writer checks membership for choices loaded asynchronously.
  const rules = form.loadOptions
    ? fields.map((field) =>
        field.type === "select" && field.asyncOptions ? { ...field, type: "string" } : field
      )
    : fields;
  validatePluginSettings(rules, values);
}

async function applyDeclarations(
  forms: SettingsDeclaration[],
  operations: Array<() => void | Promise<void>>,
  snapshot?: Record<string, unknown>[]
): Promise<PluginChangeResult> {
  const previous =
    snapshot ?? (forms.length > 1 ? await Promise.all(forms.map((form) => form.read())) : []);
  let attempted = 0;
  try {
    for (const operation of operations) {
      attempted++;
      await operation();
    }
  } catch (error) {
    // Restore earlier sections if a later writer rejects the combined form.
    for (let index = previous.length ? attempted - 1 : -1; index >= 0; index--) {
      try {
        await forms[index].write(previous[index]);
      } catch (rollbackError) {
        console.error("Failed to restore plugin settings:", rollbackError);
      }
    }
    throw error;
  }
  return {
    saved: true,
    application: forms.some((form) => form.restartRequired) ? "restart-required" : "applied"
  };
}

export async function writeSettingsDeclarations(
  forms: SettingsDeclaration[],
  values: Record<string, unknown>
) {
  const sections: Array<{
    form: SettingsDeclaration;
    fields: PluginSettingField[];
    selected: Record<string, unknown>;
  }> = [];
  for (const form of forms) {
    const fields = form.loadFields ? await form.loadFields() : form.fields();
    validateSettings(form, fields, values);
    sections.push({
      form,
      fields,
      selected: forms.length > 1 ? fieldValues(fields, values) : values
    });
  }
  const previous =
    forms.length > 1 ? await Promise.all(forms.map((form) => form.read())) : undefined;
  const changed = sections
    .map((section, index) => ({ ...section, previous: previous?.[index] }))
    .filter(
      (section) =>
        !previous ||
        Object.keys(section.selected).some(
          (key) => JSON.stringify(section.previous![key]) !== JSON.stringify(section.selected[key])
        )
    );
  return applyDeclarations(
    changed.map((section) => section.form),
    changed.map(
      ({ form, selected }) =>
        () =>
          form.write(selected)
    ),
    previous ? changed.map((section) => section.previous!) : undefined
  );
}

export async function resetSettingsDeclarations(forms: SettingsDeclaration[]) {
  const operations: Array<() => void | Promise<void>> = [];
  for (const form of forms) {
    if (form.reset) {
      operations.push(() => form.reset!());
      continue;
    }
    if (!form.defaults) throw new Error("Plugin does not provide default settings.");
    const fields = form.loadFields ? await form.loadFields() : form.fields();
    const values = fieldValues(fields, form.defaults());
    validateSettings(form, fields, values);
    operations.push(() => form.write(values));
  }
  return applyDeclarations(forms, operations);
}
