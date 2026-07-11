/**
 * ForkConfirmDialog — intercept-send confirmation for imported teammate
 * sessions. The composer stays fully writable on an imported (read-only
 * replay) session; on send this dialog asks "fork & continue?" and the
 * captured message becomes the first message of the fresh fork.
 */
import Modal from "@/src/scaffold/ModalSystem";
import React from "react";
import { useTranslation } from "react-i18next";

export interface ForkConfirmDialogProps {
  visible: boolean;
  /** Display name of the imported session's owner (dialog body). */
  ownerDisplayName: string;
  /** Fork in flight — confirm shows a spinner and both buttons lock. */
  confirming: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

const ForkConfirmDialog: React.FC<ForkConfirmDialogProps> = ({
  visible,
  ownerDisplayName,
  confirming,
  onConfirm,
  onCancel,
}) => {
  const { t } = useTranslation("navigation");

  return (
    <Modal
      visible={visible}
      title={t("collaboration.forkImported.confirmTitle")}
      onCancel={confirming ? () => undefined : onCancel}
      onOk={onConfirm}
      okText={t("collaboration.forkImported.confirm")}
      cancelText={t("collaboration.forkImported.cancel")}
      okButtonProps={{ loading: confirming }}
      cancelButtonProps={{ disabled: confirming }}
      width={460}
    >
      <div className="text-[13px] leading-relaxed text-text-2">
        {t("collaboration.forkImported.confirmBody", {
          name: ownerDisplayName,
        })}
      </div>
    </Modal>
  );
};

export default ForkConfirmDialog;
