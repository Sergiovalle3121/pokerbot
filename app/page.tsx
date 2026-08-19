import type { Metadata } from "next";
import PokerLab from "./PokerLab";

export const metadata: Metadata = {
  title: "PokerLab SNG6",
  description: "Laboratorio local y privado de Texas Hold'em 6-max.",
};

export default function Home() {
  return <PokerLab />;
}
