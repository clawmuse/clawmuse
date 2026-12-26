import { useCallback, useMemo, useState, type ReactNode } from "react";
import { UserRound } from "@/components/icons/app-icons";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { ClawMuseAccountPanel } from "./account-panel";
import {
  useClawMuseAccount,
  useClawMuseAccountContextBridge,
  useOptionalClawMuseAccountModel,
} from "./account-provider";

const SNAP_POINTS = ["85%"];

interface ClawMuseAccountButtonProps {
  prominent?: boolean;
  renderTrigger?: (input: { open: () => void; label: string }) => ReactNode;
}

/**
 * Opens the account sheet. `renderTrigger` swaps the full-width button for the caller's own
 * trigger, such as an icon in the phone sidebar's footer line.
 */
export function ClawMuseAccountButton(props: ClawMuseAccountButtonProps = {}) {
  const model = useOptionalClawMuseAccountModel();
  if (!model) return null;
  return <ClawMuseAccountButtonInner {...props} />;
}

function ClawMuseAccountButtonInner({
  renderTrigger,
  prominent = false,
}: ClawMuseAccountButtonProps) {
  const { t } = useTranslation();
  const { state } = useClawMuseAccount();
  const contextBridge = useClawMuseAccountContextBridge();
  const [visible, setVisible] = useState(false);
  const open = useCallback(() => setVisible(true), []);
  const close = useCallback(() => setVisible(false), []);
  const label = t(state.account ? "clawmuseAccount.myAccount" : "clawmuseAccount.signIn");
  const header = useMemo(() => ({ title: t("clawmuseAccount.title") }), [t]);
  return (
    <>
      {renderTrigger ? (
        renderTrigger({ open, label })
      ) : (
        <Button
          variant={prominent && !state.account ? "default" : "outline"}
          leftIcon={UserRound}
          onPress={open}
          testID="clawmuse-open-account"
        >
          {label}
        </Button>
      )}
      <AdaptiveModalSheet
        header={header}
        visible={visible}
        onClose={close}
        snapPoints={SNAP_POINTS}
        desktopMaxWidth={480}
        contextBridge={contextBridge}
        testID="clawmuse-account-dialog"
      >
        <ClawMuseAccountPanel showTitle={false} />
      </AdaptiveModalSheet>
    </>
  );
}
