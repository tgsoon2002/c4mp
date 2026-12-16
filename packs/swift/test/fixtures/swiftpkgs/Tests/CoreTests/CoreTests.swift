import XCTest
import Testing
@testable import Core
@testable import Tool
import Macros
import Blob
import Gone

final class EngineTests: XCTestCase {
  func testRun() { XCTAssertEqual(Engine().run(), 1) }
  func testStart() throws {}
}

@Test func starts() { #expect(start().run() == 1) }
