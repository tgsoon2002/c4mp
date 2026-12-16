import Foundation
import Ghost

public struct Engine {
  public init() {}
  public func run() -> Int { 1 }
}

public func start() -> Engine { Engine() }
