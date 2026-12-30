// SPDX-License-Identifier: MIT
pragma solidity ^0.9.0;

/// @notice Standalone fallback mirroring PlucoStorefront's voucher/domain
/// behaviour for SDK CI without a pluco-core checkout. When the core
/// artifact exists the suite deploys the real PlucoStorefront instead.
contract MockStorefront {
    struct Voucher {
        address creator;
        uint256 rangeStart;
        uint256 rangeEnd;
        uint256 price;
        uint64 expiresAt;
        uint256 nonce;
        address buyer;
    }

    struct Range {
        bytes32 voucherHash;
        address creator;
        address buyer;
        uint256 start;
        uint256 end;
        uint256 price;
        uint64 expiresAt;
    }

    bytes32 internal constant VOUCHER_TYPEHASH = keccak256(
        "Voucher(address creator,uint256 rangeStart,uint256 rangeEnd,uint256 price,uint64 expiresAt,uint256 nonce,address buyer)"
    );
    bytes32 internal constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    address public owner;
    address public treasury;
    uint96 public feeBps = 250;
    uint96 public royaltyBps = 750;
    uint256 public rangeCount;
    uint256 public totalSupply;
    uint256 public maxSupply = 10;
    uint256 public maxRangeSize = 5;

    mapping(uint256 => Range) public ranges;
    mapping(bytes32 => uint256) public voucherRange;
    mapping(bytes32 => bool) public usedVouchers;
    mapping(bytes32 => bool) public invalidatedVouchers;
    mapping(uint256 => bool) public usedNonces;
    mapping(address => uint256) public credits;
    mapping(uint256 => uint256) public tokenRange;
    mapping(uint256 => address) public tokenCreator;
    mapping(uint256 => bool) public mintedToken;
    mapping(uint256 => string) internal _tokenURIs;

    event RangeReserved(
        uint256 indexed rangeId,
        bytes32 indexed voucherHash,
        address indexed creator,
        uint256 rangeStart,
        uint256 rangeEnd,
        uint256 price,
        uint64 expiresAt
    );
    event Mint(uint256 indexed tokenId, address indexed buyer, address indexed creator, uint256 price, uint256 fee);
    event VoucherRedeemed(
        bytes32 indexed voucherHash,
        uint256 indexed rangeId,
        uint256 indexed tokenId,
        address buyer,
        address creator,
        uint256 price,
        uint256 fee
    );
    event VoucherInvalidated(bytes32 indexed voucherHash);
    event VoucherSignerSet(address voucherSigner);
    event TreasurySet(address treasury);
    event FeeSet(uint96 feeBps);
    event RoyaltySet(uint96 royaltyBps);
    event Withdrawn(address indexed account, uint256 amount);

    constructor() {
        owner = msg.sender;
        treasury = msg.sender;
    }

    function hashVoucher(Voucher calldata voucher) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                VOUCHER_TYPEHASH,
                voucher.creator,
                voucher.rangeStart,
                voucher.rangeEnd,
                voucher.price,
                voucher.expiresAt,
                voucher.nonce,
                voucher.buyer
            )
        );
    }

    function domainSeparator() external view returns (bytes32) {
        return keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH,
                keccak256(bytes("PLUCOStorefront")),
                keccak256(bytes("1")),
                block.chainid,
                address(this)
            )
        );
    }

    function reserve(Voucher calldata voucher, bytes calldata) external returns (uint256 rangeId) {
        bytes32 voucherHash = hashVoucher(voucher);
        require(!usedVouchers[voucherHash], "used");
        require(!usedNonces[voucher.nonce], "nonce");
        rangeId = ++rangeCount;
        ranges[rangeId] = Range({
            voucherHash: voucherHash,
            creator: voucher.creator,
            buyer: voucher.buyer,
            start: voucher.rangeStart,
            end: voucher.rangeEnd,
            price: voucher.price,
            expiresAt: voucher.expiresAt
        });
        voucherRange[voucherHash] = rangeId;
        usedVouchers[voucherHash] = true;
        usedNonces[voucher.nonce] = true;
        for (uint256 id = voucher.rangeStart; id <= voucher.rangeEnd; ++id) {
            tokenRange[id] = rangeId;
        }
        emit RangeReserved(rangeId, voucherHash, voucher.creator, voucher.rangeStart, voucher.rangeEnd, voucher.price, voucher.expiresAt);
    }

    function mintOnPurchase(uint256 rangeId, uint256 tokenId, string calldata tokenURI_) external payable returns (uint256) {
        Range storage range = ranges[rangeId];
        require(range.voucherHash != bytes32(0), "no range");
        require(!invalidatedVouchers[range.voucherHash], "invalidated");
        require(tokenId >= range.start && tokenId <= range.end, "range");
        require(!mintedToken[tokenId], "minted");
        require(msg.value == range.price, "value");
        mintedToken[tokenId] = true;
        tokenCreator[tokenId] = range.creator;
        _tokenURIs[tokenId] = tokenURI_;
        uint256 fee = (range.price * feeBps) / 10_000;
        credits[treasury] += fee;
        credits[range.creator] += range.price - fee;
        ++totalSupply;
        emit Mint(tokenId, msg.sender, range.creator, range.price, fee);
        emit VoucherRedeemed(range.voucherHash, rangeId, tokenId, msg.sender, range.creator, range.price, fee);
    }

    function invalidateVouchers(bytes32[] calldata voucherHashes) external {
        require(msg.sender == owner, "owner");
        for (uint256 i = 0; i < voucherHashes.length; ++i) {
            invalidatedVouchers[voucherHashes[i]] = true;
            emit VoucherInvalidated(voucherHashes[i]);
        }
    }

    function withdraw() external {
        uint256 amount = credits[msg.sender];
        require(amount > 0, "empty");
        credits[msg.sender] = 0;
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "transfer");
        emit Withdrawn(msg.sender, amount);
    }

    function royaltyInfo(uint256 tokenId, uint256 salePrice) external view returns (address receiver, uint256 royaltyAmount) {
        receiver = tokenCreator[tokenId] == address(0) ? owner : tokenCreator[tokenId];
        royaltyAmount = (salePrice * royaltyBps) / 10_000;
    }

    function tokenURI(uint256 tokenId) external view returns (string memory) {
        return _tokenURIs[tokenId];
    }

    function usedNonce(uint256 nonce) external view returns (bool) {
        return usedNonces[nonce];
    }
}
