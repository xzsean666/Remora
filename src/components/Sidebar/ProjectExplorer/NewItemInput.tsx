import React, { useEffect, useRef, useState } from "react";

interface NewItemInputProps {
  initialValue?: string;
  onConfirm: (name: string) => void;
  onCancel: () => void;
  isDir?: boolean;
}

export const NewItemInput: React.FC<NewItemInputProps> = ({
  initialValue = "",
  onConfirm,
  onCancel,
}) => {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const finishConfirm = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    const trimmed = value.trim();
    if (trimmed && trimmed !== initialValue) {
      onConfirm(trimmed);
    } else {
      onCancel();
    }
  };

  const finishCancel = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    onCancel();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finishConfirm();
    } else if (e.key === "Escape") {
      e.preventDefault();
      finishCancel();
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={handleKeyDown}
      onBlur={finishConfirm}
      className="w-full min-w-0 bg-vscode-bg border border-vscode-activityBarActive text-vscode-textBright text-xs px-1 py-0.5 rounded outline-none shadow-inner"
    />
  );
};
