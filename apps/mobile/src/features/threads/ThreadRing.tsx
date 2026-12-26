import { useAtomValue } from "@effect/atom-react";
import { taskRing, type TaskRun } from "@t3tools/client-runtime/state/factory-board";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";
import { View } from "react-native";
import Animated, {
  cancelAnimation,
  useSharedValue,
  useReducedMotion,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { environmentThreadShells } from "../../state/threads";

export function ThreadRing() {
  const reduced = useReducedMotion();
  const opacity = useSharedValue(1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Start and cancel the native pulse with the visible ring.
  useEffect(() => {
    opacity.set(reduced ? 1 : withRepeat(withTiming(0.42, { duration: 800 }), -1, true));
    return () => cancelAnimation(opacity);
  }, [opacity, reduced]);
  return (
    <Animated.View
      pointerEvents="none"
      className="absolute inset-0 z-10 justify-center rounded-xl border-2 border-rose-500 bg-rose-500/10"
      style={{ opacity }}
    >
      <View className="ms-0.5 size-2 rounded-full bg-rose-500" />
    </Animated.View>
  );
}

export function TaskRing({ task, environmentId }: { task: TaskRun; environmentId: EnvironmentId }) {
  const at = useAtomValue(environmentThreadShells.ringsAtom, (rings) =>
    taskRing(rings, task, environmentId),
  );
  return at ? <ThreadRing key={at} /> : null;
}
