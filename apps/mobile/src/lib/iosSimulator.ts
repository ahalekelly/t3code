import { isDevice } from "expo-device";
import { Platform } from "react-native";

export const isIosSimulator = Platform.OS === "ios" && !isDevice;
