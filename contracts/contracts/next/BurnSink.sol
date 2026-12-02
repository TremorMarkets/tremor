// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title BurnSink: an address that holds tokens for good.
/// @notice This contract has no functions at all. It has no fallback, no receive, no owner, no constructor
/// arguments and no storage. Any call to it, with or without HYPE, reverts. Because it has no code that can
/// send a token, nothing can ever move a token it holds: not the deployer, not anyone else. It exists so that
/// a token which refuses transfers to 0x0 and 0xdEaD (as $TREMOR does) can still be burned in practice: the
/// token accepts this address as a recipient, and the tokens sent here stay here.
contract BurnSink {}
