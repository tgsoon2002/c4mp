@main struct App { static func main() { platform() } }
#if os(macOS)
func platform() { print("mac") }
#elseif os(Linux)
func platform() { print("linux") }
#else
func platform() { }
#endif
