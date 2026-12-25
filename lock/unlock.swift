// unlock.swift – system authentication that unlocks the City (Touch ID, fallback the Mac password).
// Compiled by server/lock.js (swiftc) into data/unlock on the first unlock. Arguments: 1 = the reason in the system window, 2 = the title of
// the password button (both in the City language). Exit code: 0 = verified, 1 = cancelled or wrong, 2 = unavailable; the detail goes to stderr.
import Foundation
import LocalAuthentication

let args = CommandLine.arguments
let reason = args.count > 1 && !args[1].isEmpty ? args[1] : "unlock the City"
let context = LAContext()
if args.count > 2 && !args[2].isEmpty { context.localizedFallbackTitle = args[2] }
func detail(_ text: String) { FileHandle.standardError.write((text + "\n").data(using: .utf8)!) }

var error: NSError?
guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
  detail(error?.localizedDescription ?? "?")
  exit(2)
}
let done = DispatchSemaphore(value: 0)
var ok = false
context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, e in
  ok = success
  if !success { detail(e?.localizedDescription ?? "?") }
  done.signal()
}
done.wait()
exit(ok ? 0 : 1)
