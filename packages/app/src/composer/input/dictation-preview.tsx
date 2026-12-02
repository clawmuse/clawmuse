import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { isWeb } from "@/constants/platform";
import { baseColors } from "@/styles/theme";

const CARET_WIDTH = 1.5;
const CARET_HEIGHT = 21;
const BASELINE_SPACE = 4;

function ListeningCaret() {
  const gradient = useId().replace(/[^a-zA-Z0-9_-]/g, "") + "-voice";
  const reducedMotion = useReducedMotion();
  const opacity = useSharedValue(1);
  useEffect(() => {
    opacity.value = reducedMotion ? 1 : withRepeat(withTiming(0.4, { duration: 650 }), -1, true);
    return () => cancelAnimation(opacity);
  }, [opacity, reducedMotion]);
  const pulse = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View style={pulse}>
      <Svg width={CARET_WIDTH} height={CARET_HEIGHT}>
        <Defs>
          <LinearGradient id={gradient} x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor={baseColors.teal[200]} />
            <Stop offset="45%" stopColor={baseColors.blue[500]} />
            <Stop offset="100%" stopColor={baseColors.purple[500]} />
          </LinearGradient>
        </Defs>
        <Rect
          width={CARET_WIDTH}
          height={CARET_HEIGHT}
          rx={CARET_WIDTH / 2}
          fill={`url(#${gradient})`}
        />
      </Svg>
    </Animated.View>
  );
}

// Keep the indicator out of the editable buffer, including when dictating over a selection.
export function DictationPreview({
  text,
  caret,
  textStyle,
  minHeight,
  maxHeight,
}: {
  text: string;
  caret: number;
  textStyle: StyleProp<TextStyle>;
  minHeight: number;
  maxHeight: number;
}) {
  const [contentHeight, setContentHeight] = useState(minHeight);
  const viewportStyle = useMemo(
    () =>
      isWeb
        ? StyleSheet.absoluteFill
        : { height: Math.max(minHeight, Math.min(maxHeight, contentHeight)), flexShrink: 1 },
    [minHeight, maxHeight, contentHeight],
  );
  const scroll = useRef<ScrollView>(null);
  const viewport = useRef<View>(null);
  const marker = useRef<View>(null);
  const offset = useRef(0);
  const recordOffset = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = event.nativeEvent.contentOffset.y;
  }, []);
  const reveal = useCallback(() => {
    const view = viewport.current;
    const bar = marker.current;
    if (!view || !bar) return;
    view.measureInWindow((_x, top, _w, height) => {
      if (!height || view !== viewport.current) return;
      bar.measureInWindow((_left, y, _width, h) => {
        if (!h || bar !== marker.current) return;
        const delta = y < top ? y - top : Math.max(0, y + h + BASELINE_SPACE - top - height);
        if (Math.abs(delta) >= 1)
          scroll.current?.scrollTo({ y: Math.max(0, offset.current + delta), animated: false });
      });
    });
  }, []);
  const onContentSize = useCallback(
    (_width: number, height: number) => {
      if (!isWeb) setContentHeight(Math.ceil(height));
      reveal();
    },
    [reveal],
  );
  useEffect(() => {
    const frame = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(frame);
  }, [caret, text, reveal]);
  return (
    <View ref={viewport} style={viewportStyle} aria-hidden collapsable={false} onLayout={reveal}>
      <ScrollView
        ref={scroll}
        contentContainerStyle={styles.content}
        onContentSizeChange={onContentSize}
        onScroll={recordOffset}
        scrollEventThrottle={16}
        testID="dictation-preview"
      >
        <Text style={textStyle}>
          {text.slice(0, caret)}
          <View
            ref={marker}
            collapsable={false}
            onLayout={reveal}
            style={styles.marker}
            testID="dictation-caret"
          >
            <ListeningCaret />
          </View>
          {text.slice(caret)}
        </Text>
      </ScrollView>
    </View>
  );
}
const styles = StyleSheet.create({
  content: { paddingTop: 2, paddingBottom: BASELINE_SPACE },
  marker: {
    width: CARET_WIDTH,
    height: CARET_HEIGHT,
    ...(isWeb ? ({ display: "inline-flex", verticalAlign: "text-bottom" } as object) : {}),
  },
});
