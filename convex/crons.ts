import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval("updateSolPrice", { seconds: 30 }, internal.system.updateSolPrice);
crons.interval("monitorDeposits", { seconds: 30 }, internal.deposits.monitorDeposits);

export default crons;
