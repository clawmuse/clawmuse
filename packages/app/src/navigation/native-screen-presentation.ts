export interface ScreenTransitionEvent {
  data: { closing: boolean };
}

export interface ScreenTransitionNavigation {
  addListener: (
    event: "transitionStart" | "transitionEnd",
    listener: (event: ScreenTransitionEvent) => void,
  ) => () => void;
}

export function attachNativeScreenTransitions(input: {
  isWebPlatform: boolean;
  navigation: ScreenTransitionNavigation;
  onPresent: () => void;
}): () => void {
  if (input.isWebPlatform) return () => {};
  const handleTransition = ({ data }: ScreenTransitionEvent) => {
    if (!data.closing) input.onPresent();
  };
  const unsubscribeStart = input.navigation.addListener("transitionStart", handleTransition);
  const unsubscribeEnd = input.navigation.addListener("transitionEnd", handleTransition);
  return () => {
    unsubscribeStart();
    unsubscribeEnd();
  };
}
