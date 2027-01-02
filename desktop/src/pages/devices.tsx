import { useEffect, useState } from "preact/hooks";
import { type Device, soundDevices } from "../bridge.ts";
import { type Choice, Choose } from "../parts.tsx";

/** The microphones and speakers of this PC. The user may have plugged something in while another window was in front. */
export const useDevices = (): Awaited<ReturnType<typeof soundDevices>> => {
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof soundDevices>>>({ microphones: [], speakers: [] });
  useEffect(() => {
    const look = (): void => { soundDevices().then(setDevices, () => undefined); };
    look();
    addEventListener("focus", look);
    return () => removeEventListener("focus", look);
  }, []);
  return devices;
};

/** Windows gives a device a new id and a number when it sits in another socket: "Microphone (2- USB Audio)". The app knows it all the same (core/src/devices.rs). */
const withoutNumber = (name: string): string => name.replace(/\(\d+- /, "(");
const present = (list: Device[], picked: Device | null): Device | null => (picked && (list.find(({ id }) => id === picked.id) ?? list.find(({ name }) => withoutNumber(name) === withoutNumber(picked.name)))) ?? picked;
/** What was chosen elsewhere, or is unplugged now, stays in the list, or the page would show something else than what counts. */
export const withPresent = (choices: Choice[], value: string, text: string): Choice[] => (choices.some((choice) => choice.value === value) ? choices : [...choices, { value, text }]);

/** Which microphone or speaker the assistant uses. */
export const ChooseDevice = ({ title, list, picked, onPick }: { title: string; list: Device[]; picked: Device | null; onPick: (device: Device | null) => void }) => {
  const now = present(list, picked);
  return (
    <Choose
      title={title} value={now?.id ?? ""} choices={withPresent([{ value: "", text: "As in Windows" }, ...list.map(({ id, name: text }) => ({ value: id, text }))], now?.id ?? "", `${now?.name}, not connected`)}
      onChoose={(id) => onPick(list.find((one) => one.id === id) ?? null)}
    />
  );
};
