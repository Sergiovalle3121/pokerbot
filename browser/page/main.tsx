import { createRoot } from "react-dom/client";
import "../generated/app/globals.css";
import PokerLab from "../generated/app/PokerLab";

createRoot(document.getElementById("root")!).render(<PokerLab />);
