import { useState, useEffect, useCallback, useMemo, useRef } from "react";

interface UseFormOptions<T extends object> {
  initialData?: T;
  isEditMode?: boolean;
  isOpen: boolean;
  validate?: (data: T, touched: Record<string, boolean>) => Record<string, string>;
  getDefaults: () => T;
}

export function useForm<T extends object>(
  options: UseFormOptions<T>
) {
  const { initialData, isEditMode = false, isOpen, validate, getDefaults } = options;

  const getInitialFormData = useCallback((): T => {
    if (isEditMode && initialData) {
      return initialData;
    }
    return getDefaults();
  }, [isEditMode, initialData, getDefaults]);

  const [formData, setFormData] = useState<T>(getInitialFormData);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const prevIsOpenRef = useRef(isOpen);

  const reset = useCallback(() => {
    const newData = getInitialFormData();
    setFormData(newData);
    setTouched({});
  }, [getInitialFormData]);

  // Reset only when opening, not when input props change while editing.
  useEffect(() => {
    const wasClosed = !prevIsOpenRef.current && isOpen;
    if (wasClosed) {
      reset();
    }
    prevIsOpenRef.current = isOpen;
  }, [isOpen, reset]);

  const errors = useMemo<Record<string, string>>(() => {
    if (!validate) return {};
    return validate(formData, touched);
    // Preserve validation on field/touched changes, not callback identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData, touched]);

  const handleBlur = useCallback((field: string) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
  }, []);

  const updateField = useCallback(
    <K extends keyof T>(field: K, value: T[K]) => {
      setFormData((prev) => ({ ...prev, [field]: value }));
    },
    []
  );

  // What a submit would find, also in fields nobody has been in yet.
  const isValid = useMemo(() => {
    if (!validate) return true;
    const everyField = Object.fromEntries(Object.keys(formData).map((field) => [field, true]));
    return Object.keys(validate(formData, everyField)).length === 0;
  }, [formData, validate]);
  // Differs from what the form opened with (the saved record, when editing).
  const isDirty = useMemo(
    () => JSON.stringify(formData) !== JSON.stringify(getInitialFormData()),
    [formData, getInitialFormData],
  );

  return {
    formData,
    setFormData,
    updateField,
    errors,
    touched,
    handleBlur,
    isValid,
    isDirty,
    reset,
  };
}
