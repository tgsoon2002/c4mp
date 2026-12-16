// swift-tools-version:5.9
// LP-8e (b1065) parity fixture: every target kind the resolver reads, a `path:` target, a target with no files,
// a binary target (not a source target), a commented-out target, and a nested package (Sub/) that declares Core again.
import PackageDescription

let package = Package(
    name: "Pkgs",
    targets: [
        .target(name: "Core", dependencies: [.target(name: "Ghost")]),
        .executableTarget(name: "Tool", dependencies: ["Core"], path: "Apps/Tool"),
        .plugin(name: "Gen", capability: .buildTool()),
        .macro(name: "Macros"),
        .target(name: "Ghost"),
        /* .target(name: "Gone"), */
        .binaryTarget(name: "Blob", path: "Blob.xcframework"),
        .testTarget(name: "CoreTests", dependencies: ["Core", "Tool"]),
    ]
)
