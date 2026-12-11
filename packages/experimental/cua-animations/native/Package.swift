// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "DSHCUAAnimator",
    platforms: [.macOS(.v14)],
    products: [.executable(name: "dsh-cua-animator", targets: ["CuaAnimator"])],
    targets: [
        .executableTarget(name: "CuaAnimator", path: "macos"),
        .testTarget(name: "CuaAnimatorTests", dependencies: ["CuaAnimator"], path: "tests/swift"),
    ],
    swiftLanguageModes: [.v6]
)
