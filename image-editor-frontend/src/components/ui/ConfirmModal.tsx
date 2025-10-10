"use client"

import React from "react"
import { Dialog, DialogHeader, DialogTitle, DialogDescription, DialogContent, DialogFooter } from "./dialog"
import { Button } from "@/components/ui/button"

export type ConfirmModalProps = {
  open: boolean
  title?: string
  description?: React.ReactNode
  confirmText?: string
  cancelText?: string
  destructive?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export default function ConfirmModal(props: ConfirmModalProps) {
  const {
    open,
    title = "Are you sure?",
    description = "This action cannot be undone.",
    confirmText = "Confirm",
    cancelText = "Cancel",
    destructive = false,
    onConfirm,
    onCancel,
  } = props

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onCancel() }}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description ? <DialogDescription>{description}</DialogDescription> : null}
      </DialogHeader>
      <DialogContent />
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>{cancelText}</Button>
        <Button
          onClick={onConfirm}
          className={destructive ? "bg-red-600 hover:bg-red-700 text-white" : undefined}
        >
          {confirmText}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
