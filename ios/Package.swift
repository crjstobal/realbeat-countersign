// swift-tools-version:5.10
// Only for running the liveness tests from the command line: `swift test`.
// The app itself is built from RealBeat.xcodeproj.
import PackageDescription

let package = Package(
    name: "RealBeatCore",
    platforms: [.macOS(.v14), .iOS(.v17)],
    targets: [
        .target(name: "RealBeatCore", path: "RealBeat/Core"),
        .testTarget(name: "RealBeatCoreTests", dependencies: ["RealBeatCore"], path: "CoreTests"),
    ]
)
